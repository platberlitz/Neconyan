import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import test from 'node:test';
import { PROVIDER_OUTPUT_HOST_SUFFIXES } from '../public/scripts/extensions/quick-image-gen/lib/hosted-provider.js';
import { createQuickImageGenRelayRouter, quickImageGenRelayRouter, requireTrustedOutputUrl } from '../src/endpoints/quick-image-gen-relay.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');
const BLOB = 'https://orchestration-new.civitai.com/v2/consumer/blobs/12345-0.jpg?token=abc';
const BLOB_TARGET = 'https://orchestration-new.civitai.com/v2/consumer/blobs/content/12345-0.jpg?token=abc';
const CIVITAI = 'https://orchestration.civitai.com/v2/consumer/workflows';
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
const image = (bytes = PNG, status = 200, headers = {}) => new Response(bytes, { status, headers: { 'Content-Type': 'image/jpeg', ...headers } });
const redirect = (location, status = 302) => new Response(null, { status, headers: { Location: location } });

/** A router with a recording upstream, served over a real local HTTP server. */
async function serve(t, respond, options) {
    const calls = [];
    const fetchImpl = async (url, init) => {
        const call = { url, init, method: init?.method || 'GET', authorization: new Headers(init?.headers).get('authorization') || '' };
        calls.push(call);
        return respond(call, calls.length);
    };
    const router = options?.router || createQuickImageGenRelayRouter({ fetchImpl });
    const app = express();
    // /account/... requests belong to the signed-in account alice; the others carry no account.
    app.use(router);
    app.use('/account', (req, res, next) => { req.user = { profile: { handle: 'alice' } }; next(); }, router);
    app.use((error, _req, res, _next) => res.status(500).send(String(error || 'no route')));
    const server = http.createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
    const base = `http://127.0.0.1:${server.address().port}`;
    const post = (route, body, headers = {}) => fetch(`${base}${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
    return { base, post, calls };
}

test('The built-in relay answers its health check and rejects output addresses outside the provider domains before any request', async t => {
    const { base, post, calls } = await serve(t, () => { throw new Error('upstream must not be contacted'); });
    const health = await fetch(`${base}/healthz`);
    assert.equal(health.status, 204);
    assert.equal(health.headers.get('cache-control'), 'no-store');
    assert.equal(health.headers.get('x-qig-relay'), '1');
    assert.equal(calls.length, 0);

    const untrusted = [
        'https://orchestration.civitai.com.evil.example/blobs/1.jpg',
        'https://evilcivitai.com/blobs/1.jpg',
        'http://image.civitai.com/blobs/1.jpg',
        'https://user:pass@image.civitai.com/blobs/1.jpg',
        'https://127.0.0.1/blobs/1.jpg',
        'https://169.254.169.254/latest/meta-data',
        'http://[::1]/x',
        'https://image.civitai.com:8443@127.0.0.1/x',
        'file:///etc/passwd',
    ];
    for (const url of untrusted) {
        const response = await post('/civitai', { action: 'getOutput', apiKey: 'k', url });
        assert.equal(response.status, 400, url);
        assert.match((await response.json()).error, /output URL/i);
    }
    // A trailing dot on the host still names the provider's domain and is allowed there only.
    assert.equal(requireTrustedOutputUrl('civitai', 'https://image.civitai.com./a.jpg').hostname, 'image.civitai.com.');
    for (const provider of ['civitai', 'replicate', 'nanogpt']) {
        for (const suffix of PROVIDER_OUTPUT_HOST_SUFFIXES[provider]) {
            assert.equal(requireTrustedOutputUrl(provider, `https://sub.${suffix}/a.jpg`).hostname, `sub.${suffix}`);
        }
    }
    assert.throws(() => requireTrustedOutputUrl('civitai', 'https://localhost/a.jpg'), /Untrusted civitai output URL/);
    assert.throws(() => requireTrustedOutputUrl('replicate', 'https://image.civitai.com/a.jpg'), /Untrusted replicate output URL/);
    assert.throws(() => requireTrustedOutputUrl('civitai', 'https://replicate.delivery/a.jpg'), /Untrusted civitai output URL/);
    assert.throws(() => requireTrustedOutputUrl('civitai', 'https://example.r2.cloudflarestorage.com/a.jpg'), /Untrusted civitai output URL/);
    assert.throws(() => requireTrustedOutputUrl('nanogpt', 'https://image.civitai.com/a.jpg'), /Untrusted nanogpt output URL/);
    assert.throws(() => requireTrustedOutputUrl('openai', 'https://example.com/a.jpg'), /Unsupported provider/);
    assert.throws(() => requireTrustedOutputUrl('unknown', 'https://example.com/a.jpg'), /Unsupported provider/);
    assert.equal(calls.length, 0);
});

test('The default router is mounted ready to use', () => {
    assert.equal(typeof quickImageGenRelayRouter, 'function');
    assert.ok(quickImageGenRelayRouter.stack.some(layer => layer.route?.path === '/healthz'));
    assert.ok(quickImageGenRelayRouter.stack.some(layer => layer.route?.path === '/civitai'));
    assert.ok(quickImageGenRelayRouter.stack.some(layer => layer.route?.path === '/replicate'));
    assert.ok(quickImageGenRelayRouter.stack.some(layer => layer.route?.path === '/nanogpt'));
});

test('CivitAI workflow calls go to the fixed API origin with the Bearer key and return the upstream status', async t => {
    const { post, calls } = await serve(t, call => call.url.startsWith(CIVITAI)
        ? json(call.method === 'DELETE' ? { id: 'wf_1', cancelled: true } : { id: 'wf_1', steps: [] }, call.method === 'POST' ? 201 : 200)
        : json({ error: 'bad key' }, 401));
    const created = await post('/civitai', { action: 'createWorkflow', apiKey: 'k', sendOutputAuthorization: true, body: { input: { prompt: 'cat' } } });
    assert.equal(created.status, 201);
    assert.deepEqual(await created.json(), { id: 'wf_1', steps: [] });
    assert.equal(calls[0].url, `${CIVITAI}?wait=0`);
    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].authorization, 'Bearer k');
    assert.equal(calls[0].init.body, JSON.stringify({ input: { prompt: 'cat' } }));
    assert.equal(calls[0].init.redirect, 'error');
    // sendOutputAuthorization only concerns getOutput; it never changes where a workflow call goes.
    assert.equal(new Headers(calls[0].init.headers).has('X-anything'), false);

    const polled = await post('/civitai', { action: 'getWorkflow', apiKey: 'k', id: 'wf_1' });
    assert.equal(polled.status, 200);
    assert.equal(calls[1].url, `${CIVITAI}/wf_1`);
    const cancelled = await post('/civitai', { action: 'cancelWorkflow', apiKey: 'k', id: 'wf_1' });
    assert.equal(cancelled.status, 200);
    assert.equal(calls[2].method, 'DELETE');
    assert.equal(calls[2].url, `${CIVITAI}/wf_1`);
    assert.equal(created.headers.get('cache-control'), 'no-store');
    assert.equal(created.headers.get('content-type'), 'application/json; charset=utf-8');

    // The key is never placed on a path: a workflow id that is not a plain token is refused.
    const injected = await post('/civitai', { action: 'getWorkflow', apiKey: 'k', id: '../other?x=1' });
    assert.equal(injected.status, 400);
    assert.equal(calls.length, 3);
});

test('CivitAI output on a non-API host follows the provider redirect that caused the 502 UnexpectedRedirect failure', async t => {
    const { post, calls } = await serve(t, call => {
        if (call.url === BLOB) return redirect('/v2/consumer/blobs/content/12345-0.jpg?token=abc', 302);
        if (call.url === BLOB_TARGET) return image(PNG, 200, { 'Content-Type': 'image/jpeg' });
        throw new Error(`unexpected ${call.url}`);
    });
    const response = await post('/civitai', { action: 'getOutput', apiKey: 'k', url: BLOB, sendOutputAuthorization: false });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/jpeg');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), PNG);
    assert.deepEqual(calls.map(call => [call.url, call.authorization, call.init.redirect]), [
        [BLOB, '', 'manual'],
        [BLOB_TARGET, '', 'manual'],
    ]);
    assert.equal(new Headers(calls[0].init.headers).get('accept'), 'image/*,application/octet-stream');
});

test('The relay follows up to three trusted hops and refuses a longer chain', async t => {
    const hop = n => `https://image.civitai.com/hop/${n}.jpg`;
    const { post, calls } = await serve(t, call => {
        const n = Number(call.url.match(/\/hop\/(\d+)\.jpg$/)?.[1]);
        return n < 3 ? redirect(`/hop/${n + 1}.jpg`, 307) : image(PNG, 200, { 'Content-Type': 'image/png' });
    });
    const ok = await post('/civitai', { action: 'getOutput', apiKey: 'k', url: hop(0) });
    assert.equal(ok.status, 200);
    assert.equal(calls.length, 4);

    // A redirect loop is cut off after the same number of hops.
    const loop = await serve(t, () => redirect(BLOB, 302));
    const tooMany = await loop.post('/civitai', { action: 'getOutput', apiKey: 'k', url: BLOB });
    assert.equal(tooMany.status, 502);
    assert.match((await tooMany.json()).error, /redirected too many times/i);
    assert.equal(loop.calls.length, 4);
});

test('A redirect may only leave for a provider host over HTTPS, checked before it is contacted', async t => {
    for (const [location, status] of [
        ['https://evil.example/steal.jpg', 502],
        ['https://image.civitai.com.evil.example/steal.jpg', 502],
        ['https://evilexamplecivitai.com/steal.jpg', 502],
        ['http://image.civitai.com/steal.jpg', 502],
        ['https://127.0.0.1/steal.jpg', 502],
        ['http://169.254.169.254/latest/meta-data', 502],
        ['https://user:pass@image.civitai.com/steal.jpg', 502],
        ['https://replicate.delivery/x.jpg', 502],
        ['file:///etc/passwd', 502],
        ['gopher://image.civitai.com/', 502],
    ]) {
        const { post, calls } = await serve(t, () => redirect(location));
        const response = await post('/civitai', { action: 'getOutput', apiKey: 'k', url: BLOB });
        assert.equal(response.status, status, location);
        assert.match((await response.json()).error, /untrusted host/i);
        assert.deepEqual(calls.map(call => call.url), [BLOB]);
    }
    for (const location of ['', 'http://[::1', 'https://exa mple.com/']) {
        const { post, calls } = await serve(t, () => redirect(location));
        const response = await post('/civitai', { action: 'getOutput', apiKey: 'k', url: BLOB });
        assert.equal(response.status, 502, location);
        assert.equal(calls.length, 1);
    }
});

test('The API key reaches only the exact API origin, never a redirect destination elsewhere', async t => {
    const apiBlob = 'https://orchestration.civitai.com/v2/consumer/blobs/9-0.jpg';
    const authed = serve;
    // Auth was requested and the first hop is the API origin: the redirect to another host carries no key.
    {
        const { post, calls } = await authed(t, call => call.url === apiBlob ? redirect(BLOB_TARGET, 308) : image());
        const response = await post('/civitai', { action: 'getOutput', apiKey: 'secret', url: apiBlob, sendOutputAuthorization: true });
        assert.equal(response.status, 200);
        assert.deepEqual(calls.map(call => call.authorization), ['Bearer secret', '']);
    }
    // Auth was requested but the address is a sibling host: no request carries the key.
    {
        const { post, calls } = await authed(t, call => call.url === BLOB ? redirect(BLOB_TARGET, 302) : image());
        const response = await post('/civitai', { action: 'getOutput', apiKey: 'secret', url: BLOB, sendOutputAuthorization: true });
        assert.equal(response.status, 200);
        assert.deepEqual(calls.map(call => call.authorization), ['', '']);
    }
    // Auth was not requested: even the API origin receives none.
    {
        const { post, calls } = await authed(t, () => image());
        const response = await post('/civitai', { action: 'getOutput', apiKey: 'secret', url: apiBlob, sendOutputAuthorization: false });
        assert.equal(response.status, 200);
        assert.deepEqual(calls.map(call => call.authorization), ['']);
    }
    // A redirect that stays on the API origin keeps the key, because that origin already holds it.
    {
        const { post, calls } = await authed(t, call => call.url === apiBlob ? redirect('/v2/consumer/blobs/content/9.jpg', 302) : image());
        const response = await post('/civitai', { action: 'getOutput', apiKey: 'secret', url: apiBlob, sendOutputAuthorization: true });
        assert.equal(response.status, 200);
        assert.deepEqual(calls.map(call => call.authorization), ['Bearer secret', 'Bearer secret']);
        assert.ok(calls.every(call => new URL(call.url).origin === 'https://orchestration.civitai.com'));
    }
    // Once a redirect leaves the API origin, a later redirect back to it must not re-attach the key.
    {
        const cdnHop = 'https://cdn.civitai.com/temp.jpg';
        const returnHop = 'https://orchestration.civitai.com/v2/consumer/blobs/content/10.jpg';
        const { post, calls } = await authed(t, (call) => {
            if (call.url === apiBlob) return redirect(cdnHop, 302);
            if (call.url === cdnHop) return redirect(returnHop, 302);
            return image();
        });
        const response = await post('/civitai', { action: 'getOutput', apiKey: 'secret', url: apiBlob, sendOutputAuthorization: true });
        assert.equal(response.status, 200);
        assert.deepEqual(calls.map(call => call.authorization), ['Bearer secret', '', '']);
    }
});

test('Output that is not a safe raster image, or too large, is refused', async t => {
    for (const respond of [
        () => new Response('<html>sign in</html>', { headers: { 'Content-Type': 'text/html' } }),
        () => image(PNG, 200, { 'Content-Type': 'application/json' }),
        () => new Response('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', { headers: { 'Content-Type': 'image/svg+xml' } }),
        () => new Response('<svg xmlns="http://www.w3.org/2000/svg"/>', { headers: { 'Content-Type': 'image/svg+xml; charset=utf-8' } }),
    ]) {
        const { post } = await serve(t, respond);
        const response = await post('/civitai', { action: 'getOutput', apiKey: 'k', url: BLOB });
        assert.equal(response.status, 502);
        assert.match((await response.json()).error, /did not return an image/i);
    }
    for (const mime of ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif', 'image/bmp', 'application/octet-stream']) {
        const { post } = await serve(t, () => image(PNG, 200, { 'Content-Type': `${mime}; charset=binary` }));
        const response = await post('/civitai', { action: 'getOutput', apiKey: 'k', url: BLOB });
        assert.equal(response.status, 200, mime);
        assert.equal(response.headers.get('content-type')?.split(';')[0], mime);
    }
    {
        const { post } = await serve(t, () => new Response(null, { status: 304 }));
        const response = await post('/civitai', { action: 'getOutput', apiKey: 'k', url: BLOB });
        assert.equal(response.status, 502);
        assert.match((await response.json()).error, /unhandled redirect/i);
    }
    {
        const { post } = await serve(t, () => image(PNG, 200, { 'Content-Type': 'image/jpeg', 'Content-Length': String(26 * 1024 * 1024) }));
        const response = await post('/civitai', { action: 'getOutput', apiKey: 'k', url: BLOB });
        assert.equal(response.status, 502);
        assert.match((await response.json()).error, /limit/i);
    }
    {
        const { post } = await serve(t, () => image(PNG, 404, { 'Content-Type': 'text/plain' }));
        const response = await post('/civitai', { action: 'getOutput', apiKey: 'k', url: BLOB });
        assert.equal(response.status, 404);
    }
});

test('Replicate calls use the Bearer scheme and only its own output domains', async t => {
    const { post, calls } = await serve(t, call => call.url.startsWith('https://api.replicate.com/')
        ? json({ id: 'p1' }, call.method === 'POST' ? 201 : 200)
        : image(PNG, 200, { 'Content-Type': 'image/png' }));
    const created = await post('/replicate', { action: 'createPrediction', apiKey: 'k', authScheme: 'Bearer', body: { input: {} } });
    assert.equal(created.status, 201);
    assert.equal(calls.at(-1).url, 'https://api.replicate.com/v1/predictions');
    assert.equal(calls.at(-1).authorization, 'Bearer k');
    await post('/replicate', { action: 'getPrediction', apiKey: 'k', authScheme: 'bearer', id: 'p1' });
    assert.equal(calls.at(-1).url, 'https://api.replicate.com/v1/predictions/p1');
    await post('/replicate', { action: 'cancelPrediction', apiKey: 'k', authScheme: 'Bearer', id: 'p1' });
    assert.equal(calls.at(-1).url, 'https://api.replicate.com/v1/predictions/p1/cancel');
    assert.equal(calls.at(-1).method, 'POST');

    const wrongScheme = await post('/replicate', { action: 'getPrediction', apiKey: 'k', authScheme: 'Basic', id: 'p1' });
    assert.equal(wrongScheme.status, 400);

    const output = 'https://replicate.delivery/pbxt/1/out.jpg';
    const downloaded = await post('/replicate', { action: 'getOutput', apiKey: 'k', authScheme: 'Bearer', url: output, sendOutputAuthorization: true });
    assert.equal(downloaded.status, 200);
    assert.equal(calls.at(-1).url, output);
    assert.equal(calls.at(-1).authorization, '');

    for (const action of ['getOutput']) {
        const response = await post('/replicate', { action, apiKey: 'k', authScheme: 'Bearer', url: BLOB });
        assert.equal(response.status, 400);
    }
    const unknown = await post('/replicate', { action: 'deleteEverything', apiKey: 'k', authScheme: 'Bearer' });
    assert.equal(unknown.status, 400);
    const unknownProvider = await post('/openai', { action: 'createWorkflow', apiKey: 'k' });
    assert.equal(unknownProvider.status, 404);
    const unknownRoute = await post('/unknown', { action: 'getOutput', url: 'https://example.com/a.jpg' });
    assert.equal(unknownRoute.status, 404);
});

test('NanoGPT output relay preserves signed R2 query params, never sends Authorization, and validates actions, hosts, redirects and MIME types', async t => {
    const signedR2Url = 'https://a1b2c3d4e5f6.r2.cloudflarestorage.com/nanogpt/images/out-1.jpg?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=key%2F20261206%2Fauto%2Fs3%2Faws4_request&X-Amz-Signature=sig987';
    const nanogptUrl = 'https://nano-gpt.com/files/out-1.jpg?token=abc';
    const redirectR2Url = 'https://bucket.r2.cloudflarestorage.com/final.jpg?X-Amz-Signature=hop1';

    // Signed R2 URL succeeds without apiKey, preserves query parameters, and sends zero Authorization header even if apiKey is supplied.
    {
        const { post, calls } = await serve(t, () => image(PNG, 200, { 'Content-Type': 'image/jpeg' }));
        const noKey = await post('/nanogpt', { action: 'getOutput', url: signedR2Url });
        assert.equal(noKey.status, 200);
        assert.equal(noKey.headers.get('x-qig-relay'), '1');
        assert.equal(noKey.headers.get('content-type'), 'image/jpeg');
        assert.equal(noKey.headers.get('cache-control'), 'no-store');
        assert.deepEqual(Buffer.from(await noKey.arrayBuffer()), PNG);

        const withSuppliedKey = await post('/nanogpt', {
            action: 'getOutput',
            apiKey: 'secret-nanogpt-key',
            sendOutputAuthorization: true,
            url: nanogptUrl,
        });
        assert.equal(withSuppliedKey.status, 200);

        const withOutputUrlField = await post('/nanogpt', {
            action: 'getOutput',
            outputUrl: signedR2Url,
        });
        assert.equal(withOutputUrlField.status, 200);

        assert.deepEqual(calls.map(call => [call.url, call.authorization, call.init.redirect]), [
            [signedR2Url, '', 'manual'],
            [nanogptUrl, '', 'manual'],
            [signedR2Url, '', 'manual'],
        ]);
    }

    // Trusted redirect hops stay within NanoGPT output domains and never receive Authorization.
    {
        const { post, calls } = await serve(t, (call) => {
            if (call.url === nanogptUrl) return redirect(redirectR2Url, 302);
            if (call.url === redirectR2Url) return image(PNG, 200, { 'Content-Type': 'image/png' });
            throw new Error(`unexpected ${call.url}`);
        });
        const response = await post('/nanogpt', { action: 'getOutput', apiKey: 'secret', url: nanogptUrl });
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('content-type'), 'image/png');
        assert.deepEqual(calls.map(call => [call.url, call.authorization]), [
            [nanogptUrl, ''],
            [redirectR2Url, ''],
        ]);
    }

    // Untrusted redirect targets and excessive redirect hops (>3) are rejected.
    {
        let hopCount = 0;
        const { post, calls } = await serve(t, () => {
            hopCount += 1;
            return redirect(`https://a1b2c3d4e5f6.r2.cloudflarestorage.com/hop-${hopCount}.jpg`, 302);
        });
        const response = await post('/nanogpt', { action: 'getOutput', url: signedR2Url });
        assert.equal(response.status, 502);
        assert.equal(response.headers.get('x-qig-relay'), '1');
        assert.match((await response.json()).error, /too many times/i);
        assert.equal(calls.length, 4);
    }

    for (const badRedirect of [
        'https://evil.example/steal.jpg',
        'https://r2.cloudflarestorage.com.evil.example/steal.jpg',
        'http://bucket.r2.cloudflarestorage.com/steal.jpg',
        'https://127.0.0.1/steal.jpg',
        'https://image.civitai.com/steal.jpg',
    ]) {
        const { post, calls } = await serve(t, () => redirect(badRedirect, 302));
        const response = await post('/nanogpt', { action: 'getOutput', url: signedR2Url });
        assert.equal(response.status, 502, badRedirect);
        assert.match((await response.json()).error, /untrusted host/i);
        assert.deepEqual(calls.map(call => call.url), [signedR2Url]);
    }

    // Untrusted hosts and non-getOutput actions are rejected before contacting any upstream host.
    {
        const { post, calls } = await serve(t, () => { throw new Error('upstream must not be contacted'); });
        for (const badUrl of [
            'https://evil.example/x.jpg',
            'https://r2.cloudflarestorage.com.evil.example/x.jpg',
            'http://a1b2c3.r2.cloudflarestorage.com/x.jpg',
            'https://user:pass@a1b2c3.r2.cloudflarestorage.com/x.jpg',
            'https://127.0.0.1/x.jpg',
            'https://image.civitai.com/x.jpg',
        ]) {
            const response = await post('/nanogpt', { action: 'getOutput', url: badUrl });
            assert.equal(response.status, 400, badUrl);
        }
        for (const badAction of ['createWorkflow', 'createImage', 'getPrediction', 'proxy']) {
            const response = await post('/nanogpt', { action: badAction, url: signedR2Url });
            assert.equal(response.status, 400, badAction);
            assert.equal(response.headers.get('x-qig-relay'), '1');
            assert.match((await response.json()).error, /Unsupported NanoGPT action/);
        }
        assert.equal(calls.length, 0);
    }

    // Upstream 404 on /nanogpt keeps X-QIG-Relay: 1 so the browser does not confuse it with an undeployed relay.
    {
        const { post } = await serve(t, () => new Response('Not Found', { status: 404 }));
        const response = await post('/nanogpt', { action: 'getOutput', url: signedR2Url });
        assert.equal(response.status, 404);
        assert.equal(response.headers.get('x-qig-relay'), '1');
    }

    // SVG and non-image responses are rejected with 502.
    {
        const { post } = await serve(t, () => new Response('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', {
            status: 200,
            headers: { 'Content-Type': 'image/svg+xml' },
        }));
        const response = await post('/nanogpt', { action: 'getOutput', url: signedR2Url });
        assert.equal(response.status, 502);
        assert.match((await response.json()).error, /did not return an image/i);
    }
});

test('Relay request bodies are bounded JSON objects', async t => {
    const { post, calls } = await serve(t, () => json({}));
    const text = await post('/civitai', 'action=createWorkflow', { 'Content-Type': 'text/plain' });
    assert.equal(text.status, 415);
    const invalid = await post('/civitai', '{not json');
    assert.equal(invalid.status, 400);
    const array = await post('/civitai', '[1,2]');
    assert.equal(array.status, 400);
    const missing = await post('/civitai', {});
    assert.equal(missing.status, 400);
    assert.match((await missing.json()).error, /action is required/i);
    const huge = await post('/civitai', { action: 'createWorkflow', apiKey: 'k', body: { input: { prompt: 'x'.repeat(1024 * 1024 + 10) } } });
    assert.equal(huge.status, 413);
    assert.equal(calls.length, 0);
});

test('An upstream that aborts or fails is reported as 502', async t => {
    const hanging = await serve(t, () => new Promise((_, reject) => {
        const timer = setTimeout(() => reject(new DOMException('aborted', 'AbortError')), 50);
        timer.unref?.();
    }));
    const response = await hanging.post('/civitai', { action: 'getWorkflow', apiKey: 'k', id: 'w' });
    assert.equal(response.status, 502);
    assert.match((await response.json()).error, /aborted/i);

    const failing = await serve(t, () => { throw new TypeError('fetch failed'); });
    const failed = await failing.post('/civitai', { action: 'getWorkflow', apiKey: 'k', id: 'w' });
    assert.equal(failed.status, 502);
    assert.equal((await failed.json()).error, 'fetch failed');
});

test('Each account gets four concurrent relay requests and its slots are released afterwards', async t => {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const { post, calls } = await serve(t, async () => { await gate; return json({ id: 'w' }); });
    const pending = [...Array(4)].map(() => post('/account/civitai', { action: 'getWorkflow', apiKey: 'k', id: 'w' }));
    // A fifth request exceeding concurrency is rejected before parsing an oversized body.
    const oversized = JSON.stringify({ action: 'getWorkflow', apiKey: 'k', id: 'w', pad: 'x'.repeat(1024 * 1024 + 32) });
    const fifthPromise = post('/account/civitai', oversized);
    const fifthStatus = await Promise.race([fifthPromise.then(response => response.status), new Promise(resolve => setTimeout(() => resolve('timed-out'), 2000))]);
    release();
    assert.equal(fifthStatus, 429);
    assert.equal(calls.length, 4);
    const statuses = (await Promise.all([...pending, fifthPromise])).map(response => response.status);
    assert.equal(statuses.filter(status => status === 200).length, 4);
    assert.equal(statuses.filter(status => status === 429).length, 1);
    // The slots are released once the responses finish, so the next request is served.
    const later = await post('/account/civitai', { action: 'getWorkflow', apiKey: 'k', id: 'w' });
    assert.equal(later.status, 200);
});

test('Upstream Retry-After headers are forwarded on JSON responses when valid', async t => {
    let retryAfterHeader = '12';
    const { post } = await serve(t, () => new Response(JSON.stringify({ error: 'rate limited' }), {
        status: 429,
        headers: { 'Content-Type': 'application/json', 'Retry-After': retryAfterHeader },
    }));
    const numeric = await post('/civitai', { action: 'getWorkflow', apiKey: 'k', id: 'w' });
    assert.equal(numeric.status, 429);
    assert.equal(numeric.headers.get('retry-after'), '12');

    retryAfterHeader = 'Wed, 21 Oct 2026 07:28:00 GMT';
    const httpDate = await post('/civitai', { action: 'getWorkflow', apiKey: 'k', id: 'w' });
    assert.equal(httpDate.status, 429);
    assert.equal(httpDate.headers.get('retry-after'), 'Wed, 21 Oct 2026 07:28:00 GMT');

    retryAfterHeader = 'not-a-valid-delay';
    const invalid = await post('/civitai', { action: 'getWorkflow', apiKey: 'k', id: 'w' });
    assert.equal(invalid.status, 429);
    assert.equal(invalid.headers.get('retry-after'), null);
});

test('The default relay fetcher uses node-fetch through http.globalAgent', async t => {
    const upstream = http.createServer((req, res) => {
        if (req.url === '/redirect') {
            res.writeHead(302, { Location: `${upstreamBase}/workflow` });
            res.end('redirect body');
            return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'wf_agent' }));
    });
    await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => { upstream.closeAllConnections(); upstream.close(resolve); }));
    const upstreamBase = `http://127.0.0.1:${upstream.address().port}`;

    const previousAgent = http.globalAgent;
    let agentRequests = 0;
    const spyAgent = new http.Agent();
    const originalAddRequest = spyAgent.addRequest.bind(spyAgent);
    spyAgent.addRequest = function addRequest(req, options, cb) {
        agentRequests += 1;
        return originalAddRequest(req, options, cb);
    };
    http.globalAgent = spyAgent;
    t.after(() => {
        http.globalAgent = previousAgent;
        spyAgent.destroy();
    });

    // Both an omitted fetchImpl and global.fetch route through quickImageGenFetch (node-fetch).
    const defaultRouter = createQuickImageGenRelayRouter({ apiOrigins: { civitai: upstreamBase } });
    const forcedRouter = createQuickImageGenRelayRouter({ fetchImpl: global.fetch, apiOrigins: { civitai: upstreamBase } });
    const first = await serve(t, () => { throw new Error('unused'); }, { router: defaultRouter });
    const second = await serve(t, () => { throw new Error('unused'); }, { router: forcedRouter });

    const r1 = await first.post('/civitai', { action: 'getWorkflow', apiKey: 'k', id: 'wf_agent' });
    assert.equal(r1.status, 200);
    assert.deepEqual(await r1.json(), { id: 'wf_agent' });
    const r2 = await second.post('/civitai', { action: 'getWorkflow', apiKey: 'k', id: 'wf_agent' });
    assert.equal(r2.status, 200);
    assert.deepEqual(await r2.json(), { id: 'wf_agent' });
    assert.equal(agentRequests, 2);

    // Cancelling a 302 redirect body from quickImageGenFetch must not crash Node's webstream adapter.
    const { quickImageGenFetch } = await import('../src/generation/quick-image-gen-fetch.js');
    const redirectRes = await quickImageGenFetch(`${upstreamBase}/redirect`, { redirect: 'manual' });
    assert.equal(redirectRes.status, 302);
    await redirectRes.body?.cancel?.();
    await new Promise(resolve => setTimeout(resolve, 30));
});
