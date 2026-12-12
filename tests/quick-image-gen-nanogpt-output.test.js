import fs from 'node:fs';
import vm from 'node:vm';
import { parseExpressionAt } from 'acorn';
import { describe, expect, jest, test } from '@jest/globals';
import { accountGenerationOutputBytes, limitGenerationOutputResponse, reserveGenerationOutput } from '../public/scripts/extensions/quick-image-gen/lib/generation.js';
import { PROVIDER_OUTPUT_HOST_SUFFIXES, isTrustedProviderOutputUrl } from '../public/scripts/extensions/quick-image-gen/lib/hosted-provider.js';
import { clonedResponseIncludes, createAbortDeadline, getCorsFailureMessage, getCorsProxyStateKey } from '../public/scripts/extensions/quick-image-gen/lib/network-runtime.js';
import { materializeProviderImageSource, readProviderErrorResponse } from '../public/scripts/extensions/quick-image-gen/lib/provider-adapters.js';
import { providerError } from '../public/scripts/extensions/quick-image-gen/lib/provider-error.js';
import { formatLocaleSlots } from '../public/scripts/localization-format.js';
import { uiText } from '../public/scripts/ui-text.js';
import { MAX_IMAGE_BYTES, readResponseArrayBuffer, readResponseText } from '../public/scripts/extensions/quick-image-gen/lib/security.js';

const INDEX_SOURCE = fs.readFileSync(new URL('../public/scripts/extensions/quick-image-gen/index.js', import.meta.url), 'utf8');
const NANOGPT_CREATE_URL = 'https://nano-gpt.com/api/v1/images';
const R2_URL = 'https://a1b2c3d4e5f6.r2.cloudflarestorage.com/nanogpt/images/output-1.png';
const SIGNED_R2_URL = `${R2_URL}?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=abc%2F20261206&X-Amz-Signature=sig123`;
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC'), character => character.charCodeAt(0));

function sliceBlock(startMarker, endMarker) {
    const start = INDEX_SOURCE.indexOf(startMarker);
    const end = INDEX_SOURCE.indexOf(endMarker, start);
    if (start < 0 || end < 0) throw new Error(`Missing marker ${startMarker}..${endMarker}`);
    return INDEX_SOURCE.slice(start, end);
}

function sliceFunction(signature) {
    const start = INDEX_SOURCE.indexOf(signature);
    if (start < 0) throw new Error(`Missing function ${signature}`);
    const node = parseExpressionAt(INDEX_SOURCE, start, { ecmaVersion: 'latest', sourceType: 'module' });
    return INDEX_SOURCE.slice(node.start, node.end);
}

function createQigBrowserRuntime(fetchMock) {
    const blobUrls = [];
    const context = vm.createContext({
        fetch: fetchMock,
        Headers,
        Request,
        Response,
        URL,
        TextEncoder,
        TextDecoder,
        DOMException,
        AbortController,
        TransformStream,
        Date,
        Map,
        Set,
        location: { href: 'http://127.0.0.1:8000/' },
        getRequestHeaders: () => ({ 'X-CSRF-Token': 'csrf-test', Authorization: 'Basic should-not-leak' }),
        PROVIDER_OUTPUT_HOST_SUFFIXES,
        MAX_IMAGE_BYTES,
        isTrustedProviderOutputUrl,
        readProviderErrorResponse,
        providerError,
        formatLocaleSlots,
        uiText,
        readResponseArrayBuffer,
        readResponseText,
        limitGenerationOutputResponse,
        accountGenerationOutputBytes,
        materializeProviderImageSource,
        getCorsProxyStateKey,
        clonedResponseIncludes,
        getCorsFailureMessage,
        createAbortDeadline,
        createTransientImageObjectUrl: (buffer) => {
            const url = `blob:http://127.0.0.1:8000/${blobUrls.length + 1}`;
            blobUrls.push({ url, bytes: new Uint8Array(buffer) });
            return url;
        },
        civitaiFetch: () => { throw new Error('unexpected civitaiFetch'); },
    });
    const code = [
        sliceFunction('function getAbortError(signal,'),
        sliceBlock('const QIG_RELAY_BASE = "/api/plugins/quick-image-gen-relay";', '// A1111 Model API helpers'),
        sliceFunction('function getHostedProviderOutputRequest(provider, settings)'),
        sliceFunction('function accountInlineGenerationOutput(source, output)'),
        sliceFunction('async function materializeGenerationImageSource(source, options, output)'),
        sliceFunction('async function materializeHostedProviderOutput(source, provider, settings, signal, output)'),
        'this.__exports = { corsFetch, materializeHostedProviderOutput, qigRelayAvailable, _corsProxyStates, _corsProxyOrigins, makeTypeError: (msg) => new TypeError(msg) };',
    ].join('\n');
    vm.runInContext(code, context);
    return { ...context.__exports, blobUrls };
}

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

    test('routes NanoGPT R2 signed output URLs through the relay without sending any API key', async () => {
        const calls = [];
        const runtime = createQigBrowserRuntime(async (url, init = {}) => {
            calls.push({ url, method: init.method || 'GET', headers: init.headers, body: init.body });
            if (url === '/api/plugins/quick-image-gen-relay/healthz') {
                return new Response(null, { status: 204 });
            }
            if (url === '/api/plugins/quick-image-gen-relay/nanogpt') {
                return new Response(PNG, { status: 200, headers: { 'content-type': 'image/jpeg' } });
            }
            throw new Error(`Unexpected fetch to ${url}`);
        });

        const output = reserveGenerationOutput({ bytes: 0, count: 0, error: null });
        const result = await runtime.materializeHostedProviderOutput(
            SIGNED_R2_URL,
            'nanogpt',
            { nanogptKey: 'secret-nanogpt-key' },
            new AbortController().signal,
            output,
        );
        expect(result).toBe('blob:http://127.0.0.1:8000/1');
        expect(runtime.blobUrls[0].bytes).toEqual(PNG);
        expect(calls).toHaveLength(2);
        expect(calls[0].url).toBe('/api/plugins/quick-image-gen-relay/healthz');
        expect(calls[1].url).toBe('/api/plugins/quick-image-gen-relay/nanogpt');
        expect(calls[1].method).toBe('POST');
        expect(calls[1].headers['X-CSRF-Token']).toBe('csrf-test');
        expect(calls[1].headers['Content-Type']).toBe('application/json');
        expect(calls[1].headers.Authorization).toBeUndefined();
        expect(JSON.parse(calls[1].body)).toEqual({ action: 'getOutput', url: SIGNED_R2_URL });
        expect(JSON.parse(calls[1].body)).not.toHaveProperty('apiKey');
    });

    test('propagates relay 400/429/502 and upstream 404 (X-QIG-Relay: 1) errors without falling back to corsFetch', async () => {
        for (const status of [400, 404, 429, 502]) {
            const calls = [];
            const runtime = createQigBrowserRuntime(async (url) => {
                calls.push(url);
                if (url === '/api/plugins/quick-image-gen-relay/healthz') {
                    return new Response(null, { status: 204, headers: { 'X-QIG-Relay': '1' } });
                }
                if (url === '/api/plugins/quick-image-gen-relay/nanogpt') {
                    return new Response(JSON.stringify({ error: `relay status ${status}` }), {
                        status,
                        headers: { 'Content-Type': 'application/json', 'X-QIG-Relay': '1' },
                    });
                }
                throw new Error(`Unexpected fallback fetch to ${url}`);
            });

            await expect(runtime.materializeHostedProviderOutput(
                SIGNED_R2_URL,
                'nanogpt',
                { nanogptKey: 'secret-nanogpt-key' },
                new AbortController().signal,
                reserveGenerationOutput({ bytes: 0, count: 0, error: null }),
            )).rejects.toThrow(`NanoGPT output error ${status}: relay status ${status}`);

            // Repeat once to confirm X-QIG-Relay: 1 preserved the positive relay cache without re-probing /healthz.
            await expect(runtime.materializeHostedProviderOutput(
                SIGNED_R2_URL,
                'nanogpt',
                { nanogptKey: 'secret-nanogpt-key' },
                new AbortController().signal,
                reserveGenerationOutput({ bytes: 0, count: 0, error: null }),
            )).rejects.toThrow(`NanoGPT output error ${status}: relay status ${status}`);

            expect(calls).toEqual([
                '/api/plugins/quick-image-gen-relay/healthz',
                '/api/plugins/quick-image-gen-relay/nanogpt',
                '/api/plugins/quick-image-gen-relay/nanogpt',
            ]);
        }
    });

    test('falls back to corsFetch when /nanogpt returns 404 without X-QIG-Relay header', async () => {
        const calls = [];
        const runtime = createQigBrowserRuntime(async (url) => {
            calls.push(url);
            if (url === '/api/plugins/quick-image-gen-relay/healthz') {
                return new Response(null, { status: 204 });
            }
            if (url === '/api/plugins/quick-image-gen-relay/nanogpt') {
                return new Response('Not Found', { status: 404 });
            }
            if (url === SIGNED_R2_URL) {
                throw runtime.makeTypeError('CORS blocked');
            }
            if (url === `/proxy/${encodeURIComponent(SIGNED_R2_URL)}`) {
                return new Response(PNG, { status: 200, headers: { 'content-type': 'image/png' } });
            }
            throw new Error(`Unexpected fetch to ${url}`);
        });

        const result = await runtime.materializeHostedProviderOutput(
            SIGNED_R2_URL,
            'nanogpt',
            { nanogptKey: 'secret-nanogpt-key' },
            new AbortController().signal,
            reserveGenerationOutput({ bytes: 0, count: 0, error: null }),
        );
        expect(result).toBe('blob:http://127.0.0.1:8000/1');
        expect(calls).toEqual([
            '/api/plugins/quick-image-gen-relay/healthz',
            '/api/plugins/quick-image-gen-relay/nanogpt',
            SIGNED_R2_URL,
            `/proxy/${encodeURIComponent(SIGNED_R2_URL)}`,
        ]);
        // Missing X-QIG-Relay resets relay availability so the next call re-checks /healthz.
        expect(await runtime.qigRelayAvailable()).toBe(true);
        expect(calls.filter(url => url === '/api/plugins/quick-image-gen-relay/healthz')).toHaveLength(2);
    });

    test('skips the relay for inline NanoGPT data URLs and rejects untrusted NanoGPT hosts early', async () => {
        const fetchMock = jest.fn(async () => {
            throw new Error('relay or network must not be called');
        });
        const runtime = createQigBrowserRuntime(fetchMock);
        const inlineDataUrl = `data:image/png;base64,${Buffer.from(PNG).toString('base64')}`;

        const output = reserveGenerationOutput({ bytes: 0, count: 0, error: null });
        const result = await runtime.materializeHostedProviderOutput(
            inlineDataUrl,
            'nanogpt',
            { nanogptKey: 'secret-nanogpt-key' },
            new AbortController().signal,
            output,
        );
        expect(result).toBe('blob:http://127.0.0.1:8000/1');
        expect(runtime.blobUrls[0].bytes).toEqual(PNG);
        expect(fetchMock).not.toHaveBeenCalled();

        await expect(runtime.materializeHostedProviderOutput(
            'https://evil.example/image.png',
            'nanogpt',
            { nanogptKey: 'secret-nanogpt-key' },
            new AbortController().signal,
            reserveGenerationOutput({ bytes: 0, count: 0, error: null }),
        )).rejects.toThrow(/untrusted host/i);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    test('falls back to URL-encoded corsFetch /proxy/ when the relay is unavailable and preserves query params', async () => {
        const calls = [];
        const runtime = createQigBrowserRuntime(async (url, init = {}) => {
            calls.push({ url, method: init.method || 'GET', headers: new Headers(init.headers) });
            if (url === '/api/plugins/quick-image-gen-relay/healthz') {
                return new Response(null, { status: 404 });
            }
            if (url === SIGNED_R2_URL) {
                throw runtime.makeTypeError('Failed to fetch');
            }
            if (url === `/proxy/${encodeURIComponent(SIGNED_R2_URL)}`) {
                return new Response(PNG, { status: 200, headers: { 'content-type': 'image/png' } });
            }
            throw new Error(`Unexpected fetch to ${url}`);
        });

        const output = reserveGenerationOutput({ bytes: 0, count: 0, error: null });
        const result = await runtime.materializeHostedProviderOutput(
            SIGNED_R2_URL,
            'nanogpt',
            { nanogptKey: 'secret-nanogpt-key' },
            new AbortController().signal,
            output,
        );
        expect(result).toBe('blob:http://127.0.0.1:8000/1');
        expect(runtime.blobUrls[0].bytes).toEqual(PNG);
        expect(calls.map(call => call.url)).toEqual([
            '/api/plugins/quick-image-gen-relay/healthz',
            SIGNED_R2_URL,
            `/proxy/${encodeURIComponent(SIGNED_R2_URL)}`,
        ]);
        expect(calls[1].headers.has('authorization')).toBe(false);
        expect(calls[2].headers.has('authorization')).toBe(false);
        expect(calls[2].url).not.toContain('?X-Amz-');
    });

    test('corsFetch URL-encodes /proxy/ targets, allows HEAD 404 probes on a working proxy, and fails cleanly when proxy is disabled', async () => {
        const workingCalls = [];
        const workingRuntime = createQigBrowserRuntime(async (url, init = {}) => {
            const method = init.method || 'GET';
            workingCalls.push({ url, method });
            if (url.startsWith('https://api.example/')) {
                throw workingRuntime.makeTypeError('CORS blocked');
            }
            if (method === 'HEAD' && url.startsWith('/proxy/')) {
                return new Response(null, { status: 404 });
            }
            if (method === 'POST' && url.startsWith('/proxy/')) {
                return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
            }
            throw new Error(`Unexpected ${method} ${url}`);
        });

        const postTarget = 'https://api.example/v1/generate?X-Amz-Signature=abc123&foo=bar';
        const postRes = await workingRuntime.corsFetch(postTarget, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ prompt: 'cat' }),
        });
        expect(postRes.status).toBe(200);
        expect(workingRuntime._corsProxyOrigins.has('https://api.example')).toBe(true);
        expect([...workingRuntime._corsProxyStates.values()]).toContain(2);
        expect(workingCalls).toEqual([
            { url: 'https://api.example/v1/generate', method: 'HEAD' },
            { url: `/proxy/${encodeURIComponent('https://api.example/v1/generate')}`, method: 'HEAD' },
            { url: `/proxy/${encodeURIComponent(postTarget)}`, method: 'POST' },
        ]);

        const disabledCalls = [];
        const disabledRuntime = createQigBrowserRuntime(async (url, init = {}) => {
            disabledCalls.push({ url, method: init.method || 'GET' });
            if (url.startsWith('https://cdn.example/')) {
                throw disabledRuntime.makeTypeError('CORS blocked');
            }
            if (url.startsWith('/proxy/')) {
                return new Response('CORS proxy is disabled. Enable it in config.yaml or use the --corsProxy flag.', { status: 404 });
            }
            throw new Error(`Unexpected ${url}`);
        });

        const getTarget = 'https://cdn.example/asset.png?X-Amz-Signature=abc123&foo=bar';
        await expect(disabledRuntime.corsFetch(getTarget, { method: 'GET' })).rejects.toThrow(/enableCorsProxy/i);
        expect(disabledCalls[1].url).toBe(`/proxy/${encodeURIComponent(getTarget)}`);
        expect(disabledRuntime._corsProxyOrigins.has('https://cdn.example')).toBe(false);
        expect([...disabledRuntime._corsProxyStates.values()]).toContain(-1);
        expect([...disabledRuntime._corsProxyStates.values()]).not.toContain(2);

        // Once marked disabled (-1), a subsequent GET fails immediately without calling /proxy/ again.
        const countBefore = disabledCalls.length;
        await expect(disabledRuntime.corsFetch(getTarget, { method: 'GET' })).rejects.toThrow(/enableCorsProxy/i);
        expect(disabledCalls.slice(countBefore).some(call => call.url.startsWith('/proxy/'))).toBe(false);
    });
});
