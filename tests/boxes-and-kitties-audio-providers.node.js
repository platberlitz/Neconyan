import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import express from 'express';

import { router, useBodyParsers } from '../src/endpoints/boxes-and-kitties.js';
import { testing } from '../src/boxes-and-kitties/service.js';
import { CUSTOM_NOTICE, setAudioProviderTestHooks } from '../src/boxes-and-kitties/audio/providers.js';
import { PREVIEW_TTL_MS, audioJobTesting } from '../src/boxes-and-kitties/audio/jobs.js';
import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(new URL('../default/config.yaml', import.meta.url).pathname);

const MP3 = Buffer.concat([Buffer.from('ID3\u0004\u0000\u0000\u0000\u0000\u0000\u0000', 'latin1'), Buffer.from([0xFF, 0xFB, 0x90, 0x64]), Buffer.alloc(4000, 7)]);
const OGG = Buffer.concat([Buffer.from('OggS', 'latin1'), Buffer.alloc(3000, 2)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), Buffer.alloc(200, 4)]);
const ELEVEN_KEY = 'sk-eleven-secret-7731';
const STABILITY_KEY = 'sk-stability-secret-4419';
const CUSTOM_KEY = 'custom-secret-9902';

/** One mock server for every provider. Records what it was sent. */
function startProviders() {
    const seen = [];
    const held = new Set();
    let polls = 0;
    const server = http.createServer((req, res) => {
        const chunks = [];
        req.on('data', chunk => chunks.push(chunk));
        req.on('end', () => {
            const raw = Buffer.concat(chunks);
            const text = raw.toString('utf8');
            let body = null;
            try {
                body = JSON.parse(text);
            } catch {
                body = null;
            }
            const url = new URL(req.url, 'http://mock');
            seen.push({ method: req.method, path: url.pathname, query: url.search, headers: req.headers, body, text });
            const audio = (bytes, type = 'audio/mpeg') => {
                res.writeHead(200, { 'content-type': type, 'content-length': bytes.length });
                res.end(bytes);
            };
            const json = (status, value) => {
                res.writeHead(status, { 'content-type': 'application/json' });
                res.end(JSON.stringify(value));
            };
            if (url.pathname === '/v1/sound-generation') {
                if (req.headers['xi-api-key'] !== ELEVEN_KEY) return json(401, { detail: `Invalid key ${req.headers['xi-api-key']} xi-api-key: ${req.headers['xi-api-key']}` });
                const prompt = String(body?.text || '');
                if (prompt.includes('busy')) return json(429, { detail: 'too many' });
                if (prompt.includes('broken')) return json(500, { detail: `<b>upstream</b> failed for ${ELEVEN_KEY}` });
                if (prompt.includes('picture')) return audio(PNG);
                if (prompt.includes('bounce') || url.searchParams.has('bounce')) {
                    res.writeHead(302, { location: `/v1/sound-generation?bounce=${seen.length}` });
                    return res.end();
                }
                if (prompt.includes('slow')) {
                    held.add(res);
                    res.on('close', () => held.delete(res));
                    return undefined;
                }
                return audio(MP3);
            }
            if (url.pathname === '/v1/music') {
                if (req.headers['xi-api-key'] !== ELEVEN_KEY) return json(401, { detail: 'no' });
                return audio(MP3);
            }
            if (url.pathname === '/v2beta/audio/stable-audio-2/text-to-audio') {
                if (req.headers.authorization !== `Bearer ${STABILITY_KEY}`) return json(401, { errors: ['bad key'] });
                return audio(MP3);
            }
            if (url.pathname === '/custom' && req.method === 'POST') {
                if (body?.prompt?.includes('inline')) return json(200, { audio: OGG.toString('base64') });
                if (body?.prompt?.includes('fails')) return json(200, { status: 'failed', error: `quota <i>gone</i> ${CUSTOM_KEY}` });
                if (body?.prompt?.includes('huge')) {
                    res.writeHead(200, { 'content-type': 'audio/mpeg', 'content-length': String(30 * 1024 * 1024) });
                    return res.end(MP3);
                }
                polls = 0;
                return json(200, { id: 'remote-1', progress: 0.1 });
            }
            if (url.pathname === '/custom/remote-1' && req.method === 'GET') {
                polls++;
                if (polls < 3) return json(200, { status: 'pending', progress: polls * 0.3 });
                return audio(OGG, 'audio/ogg');
            }
            return json(404, { error: 'missing' });
        });
    });
    return new Promise(resolve => {
        server.listen(0, '127.0.0.1', () => {
            resolve({
                server,
                seen,
                held,
                base: `http://127.0.0.1:${server.address().port}`,
                pollCount: () => polls,
            });
        });
    });
}

function startApp(baseRoot) {
    const app = express();
    useBodyParsers(app);
    app.use((req, _res, next) => {
        const account = String(req.headers['x-test-account'] || 'alice');
        const dir = path.join(baseRoot, account);
        fs.mkdirSync(dir, { recursive: true });
        req.user = { profile: { handle: account, admin: req.headers['x-test-admin'] === '1' }, directories: { root: dir } };
        next();
    });
    app.use('/api/boxes-and-kitties', router);
    return new Promise(resolve => {
        const server = app.listen(0, '127.0.0.1', () => {
            resolve({ server, url: `http://127.0.0.1:${server.address().port}/api/boxes-and-kitties` });
        });
    });
}

const replies = [];

async function call(url, method, route, body, { account = 'alice', headers = {} } = {}) {
    const response = await fetch(`${url}${route}`, {
        method,
        headers: { 'x-test-account': account, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const type = response.headers.get('content-type') || '';
    const data = type.includes('json') ? await response.json() : Buffer.from(await response.arrayBuffer());
    if (type.includes('json')) replies.push(JSON.stringify(data));
    return { status: response.status, data, headers: response.headers };
}

async function waitJob(url, id, { account = 'alice' } = {}) {
    for (let i = 0; i < 400; i++) {
        const listed = await call(url, 'GET', '/audio/jobs', undefined, { account });
        const job = listed.data.jobs.find(item => item.id === id);
        if (!job || !['queued', 'running'].includes(job.state)) return job;
        await new Promise(resolve => setTimeout(resolve, 15));
    }
    throw new Error(`job ${id} did not settle`);
}

function filesUnder(dir) {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
        const full = path.join(dir, entry.name);
        return entry.isDirectory() ? filesUnder(full) : [full];
    });
}

describe('Boxes & Kitties AI audio services', () => {
    let baseRoot;
    let app;
    let mock;

    before(async () => {
        baseRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-audio-providers-'));
        mock = await startProviders();
        app = await startApp(baseRoot);
        audioJobTesting.setTiming({ pollMs: 10, pollLimitMs: 5000 });
    });

    afterEach(() => {
        setAudioProviderTestHooks({ baseUrls: { elevenlabs: mock.base, stability: mock.base }, allowPrivate: true });
    });

    after(async () => {
        audioJobTesting.reset();
        audioJobTesting.setTiming({});
        setAudioProviderTestHooks({});
        for (const res of mock.held) res.destroy();
        mock.server.closeAllConnections?.();
        await new Promise(resolve => mock.server.close(resolve));
        app.server.closeAllConnections?.();
        await new Promise(resolve => app.server.close(resolve));
        await testing.idle();
        testing.restart();
        fs.rmSync(baseRoot, { recursive: true, force: true });
    });

    it('lists services with key presence only and stores keys server-side', async () => {
        setAudioProviderTestHooks({ baseUrls: { elevenlabs: mock.base, stability: mock.base }, allowPrivate: true });
        const empty = await call(app.url, 'GET', '/audio/providers');
        assert.equal(empty.status, 200);
        assert.deepEqual(empty.data.providers.map(item => item.id), ['elevenlabs-sfx', 'elevenlabs-music', 'stable-audio', 'generic-http']);
        assert.ok(empty.data.providers.every(item => item.hasKey === false));
        const custom = empty.data.providers.find(item => item.id === 'generic-http');
        assert.equal(custom.notice, CUSTOM_NOTICE);
        assert.equal(custom.needsUrl, true);

        const saved = await call(app.url, 'PUT', '/audio/providers/elevenlabs-sfx/key', { key: ELEVEN_KEY });
        assert.equal(saved.status, 200, JSON.stringify(saved.data));
        assert.equal(saved.data.providers.find(item => item.id === 'elevenlabs-sfx').hasKey, true);
        assert.equal(saved.data.providers.find(item => item.id === 'elevenlabs-music').hasKey, true, 'both ElevenLabs services share one key');
        await call(app.url, 'PUT', '/audio/providers/stable-audio/key', { key: STABILITY_KEY });
        assert.ok(fs.existsSync(path.join(baseRoot, 'alice', 'secrets.json')), 'keys live in the account secrets file');

        const other = await call(app.url, 'GET', '/audio/providers', undefined, { account: 'bob' });
        assert.ok(other.data.providers.every(item => item.hasKey === false), 'keys belong to one account');

        const badUrl = await call(app.url, 'PUT', '/audio/providers/generic-http/key', { url: 'ftp://example.com/x' });
        assert.equal(badUrl.status, 400);
        const noUrl = await call(app.url, 'PUT', '/audio/providers/stable-audio/key', { url: 'https://example.com' });
        assert.equal(noUrl.status, 400);
        const unknown = await call(app.url, 'PUT', '/audio/providers/suno/key', { key: 'x' });
        assert.equal(unknown.status, 404);
        const unknownField = await call(app.url, 'PUT', '/audio/providers/stable-audio/key', { key: 'x', header: 'y' });
        assert.equal(unknownField.status, 400);
    });

    it('makes a sound effect, previews it with Range and keeps it in the Library', async () => {
        const started = await call(app.url, 'POST', '/audio/generate', {
            provider: 'elevenlabs-sfx', kind: 'sfx', description: 'a lantern creaking', seconds: 99, loop: true,
        });
        assert.equal(started.status, 202, JSON.stringify(started.data));
        const job = await waitJob(app.url, started.data.job.id);
        assert.equal(job.state, 'ready', JSON.stringify(job));
        assert.equal(job.mime, 'audio/mpeg');
        const sent = mock.seen.at(-1);
        assert.equal(sent.path, '/v1/sound-generation');
        assert.equal(sent.query, '?output_format=mp3_44100_128');
        assert.equal(sent.headers['xi-api-key'], ELEVEN_KEY);
        assert.deepEqual(sent.body, { text: 'a lantern creaking', duration_seconds: 22, loop: true }, 'seconds are clamped to the service limit');

        const ranged = await fetch(`${app.url}/audio/jobs/${job.id}/preview`, { headers: { 'x-test-account': 'alice', range: 'bytes=0-9' } });
        assert.equal(ranged.status, 206);
        assert.equal(ranged.headers.get('content-type'), 'audio/mpeg');
        assert.equal(ranged.headers.get('x-content-type-options'), 'nosniff');
        assert.match(ranged.headers.get('content-security-policy'), /sandbox/);
        assert.equal(Buffer.from(await ranged.arrayBuffer()).length, 10);
        const foreign = await call(app.url, 'GET', `/audio/jobs/${job.id}/preview`, undefined, { account: 'bob' });
        assert.equal(foreign.status, 404, 'another account cannot read the preview');

        const kept = await call(app.url, 'POST', `/audio/jobs/${job.id}/keep`, { name: 'Lantern creak' });
        assert.equal(kept.status, 201, JSON.stringify(kept.data));
        assert.equal(kept.data.item.source, 'ai');
        assert.equal(kept.data.item.provider, 'elevenlabs-sfx');
        assert.equal(kept.data.item.kind, 'sfx');
        assert.equal(kept.data.item.name, 'Lantern creak');
        assert.ok(kept.data.items.some(item => item.id === kept.data.item.id));
        const gone = await call(app.url, 'GET', `/audio/jobs/${job.id}/preview`);
        assert.equal(gone.status, 404, 'Keep clears the preview');
        const assigned = await call(app.url, 'PUT', '/audio/assignments', {
            revision: 0, sfx: { 'dice-roll': { type: 'library', id: kept.data.item.id } },
        });
        assert.equal(assigned.status, 200, JSON.stringify(assigned.data));
        assert.equal(assigned.data.resolved.sfx['dice-roll'].source, 'ai');
    });

    it('makes music with ElevenLabs Music and Stable Audio', async () => {
        const eleven = await call(app.url, 'POST', '/audio/generate', { provider: 'elevenlabs-music', kind: 'music', description: 'calm harbour', seconds: 30 });
        assert.equal(eleven.status, 202);
        assert.equal((await waitJob(app.url, eleven.data.job.id)).state, 'ready');
        assert.equal(mock.seen.at(-1).path, '/v1/music');
        assert.deepEqual(mock.seen.at(-1).body, { prompt: 'calm harbour', music_length_ms: 30000 });
        await call(app.url, 'POST', `/audio/jobs/${eleven.data.job.id}/discard`, {});

        const stable = await call(app.url, 'POST', '/audio/generate', { provider: 'stable-audio', kind: 'music', description: 'storm drums', seconds: 12.4 });
        assert.equal(stable.status, 202);
        assert.equal((await waitJob(app.url, stable.data.job.id)).state, 'ready');
        const sent = mock.seen.at(-1);
        assert.equal(sent.path, '/v2beta/audio/stable-audio-2/text-to-audio');
        assert.match(sent.headers['content-type'], /^multipart\/form-data; boundary=/);
        assert.match(sent.text, /name="prompt"\r\n\r\nstorm drums/);
        assert.match(sent.text, /name="duration"\r\n\r\n12/);
        assert.match(sent.text, /name="output_format"\r\n\r\nmp3/);
        const discarded = await call(app.url, 'POST', `/audio/jobs/${stable.data.job.id}/discard`, {});
        assert.equal(discarded.status, 200);
        assert.equal((await call(app.url, 'GET', `/audio/jobs/${stable.data.job.id}/preview`)).status, 404);
    });

    it('refuses requests the service cannot take before calling it', async () => {
        const before = mock.seen.length;
        const wrongKind = await call(app.url, 'POST', '/audio/generate', { provider: 'elevenlabs-sfx', kind: 'music', description: 'x' });
        assert.equal(wrongKind.status, 400);
        assert.equal(wrongKind.data.error, 'wrong_kind');
        const noKey = await call(app.url, 'POST', '/audio/generate', { provider: 'stable-audio', kind: 'sfx', description: 'x' }, { account: 'bob' });
        assert.equal(noKey.status, 400);
        assert.equal(noKey.data.error, 'no_key');
        const noUrl = await call(app.url, 'POST', '/audio/generate', { provider: 'generic-http', kind: 'sfx', description: 'x' }, { account: 'bob' });
        assert.equal(noUrl.status, 400);
        assert.equal(noUrl.data.error, 'no_url');
        const blank = await call(app.url, 'POST', '/audio/generate', { provider: 'elevenlabs-sfx', kind: 'sfx', description: '   ' });
        assert.equal(blank.status, 400);
        const tooLong = await call(app.url, 'POST', '/audio/generate', { provider: 'elevenlabs-sfx', kind: 'sfx', description: 'x'.repeat(500) });
        assert.equal(tooLong.status, 400);
        const extra = await call(app.url, 'POST', '/audio/generate', { provider: 'elevenlabs-sfx', kind: 'sfx', description: 'x', url: 'http://evil' });
        assert.equal(extra.status, 400);
        assert.equal(mock.seen.length, before, 'no request reached the service');
    });

    it('explains failures honestly and never echoes the key', async () => {
        const cases = [
            ['busy rain', /ElevenLabs Sound Effects is busy or your plan is out of credit/],
            ['broken bell', /ElevenLabs Sound Effects had a problem: upstream .*failed for \[(hidden|redacted)\]/],
            ['picture of a cat', /ElevenLabs Sound Effects sent something that is not audio/],
            ['bounce bounce', /ElevenLabs Sound Effects redirected too many times/],
        ];
        for (const [description, pattern] of cases) {
            const started = await call(app.url, 'POST', '/audio/generate', { provider: 'elevenlabs-sfx', kind: 'sfx', description });
            assert.equal(started.status, 202, description);
            const job = await waitJob(app.url, started.data.job.id);
            assert.equal(job.state, 'failed', description);
            assert.match(job.error, pattern);
            assert.match(job.error, /Your current sound effects are unchanged\.$/);
            assert.ok(!job.error.includes(ELEVEN_KEY), 'the key is scrubbed');
            assert.ok(!job.error.includes('<b>'), 'markup is stripped');
            await call(app.url, 'POST', `/audio/jobs/${job.id}/discard`, {});
        }

        await call(app.url, 'PUT', '/audio/providers/elevenlabs-sfx/key', { key: 'sk-wrong-key-0000' });
        const wrong = await call(app.url, 'POST', '/audio/generate', { provider: 'elevenlabs-sfx', kind: 'sfx', description: 'door' });
        const failed = await waitJob(app.url, wrong.data.job.id);
        assert.equal(failed.state, 'failed');
        assert.match(failed.error, /did not accept the key\. Check it in the Audio tab\./);
        assert.ok(!failed.error.includes('sk-wrong-key-0000'));
        await call(app.url, 'POST', `/audio/jobs/${failed.id}/discard`, {});
        await call(app.url, 'PUT', '/audio/providers/elevenlabs-sfx/key', { key: ELEVEN_KEY });

        setAudioProviderTestHooks({ baseUrls: { elevenlabs: mock.base, stability: mock.base }, allowPrivate: true, timeoutMs: 150 });
        const slow = await call(app.url, 'POST', '/audio/generate', { provider: 'elevenlabs-sfx', kind: 'sfx', description: 'slow wind' });
        const timedOut = await waitJob(app.url, slow.data.job.id);
        assert.equal(timedOut.state, 'failed');
        assert.match(timedOut.error, /ElevenLabs Sound Effects did not answer\./);
        await call(app.url, 'POST', `/audio/jobs/${timedOut.id}/discard`, {});
    });

    it('runs one job per account and stops it on request', async () => {
        for (let i = 0; i < 100 && mock.held.size > 0; i++) await new Promise(resolve => setTimeout(resolve, 10));
        const slow = await call(app.url, 'POST', '/audio/generate', { provider: 'elevenlabs-sfx', kind: 'sfx', description: 'slow tide' });
        assert.equal(slow.status, 202);
        for (let i = 0; i < 100 && mock.held.size === 0; i++) await new Promise(resolve => setTimeout(resolve, 10));
        assert.equal(mock.held.size, 1, 'the request reached the service');
        const second = await call(app.url, 'POST', '/audio/generate', { provider: 'elevenlabs-sfx', kind: 'sfx', description: 'another' });
        assert.equal(second.status, 409);
        assert.equal(second.data.error, 'audio_job_busy');
        const cancelled = await call(app.url, 'POST', `/audio/jobs/${slow.data.job.id}/cancel`, {});
        assert.equal(cancelled.status, 200);
        assert.equal(cancelled.data.job.state, 'cancelled');
        for (let i = 0; i < 100 && mock.held.size > 0; i++) await new Promise(resolve => setTimeout(resolve, 10));
        assert.equal(mock.held.size, 0, 'the outbound request was aborted');
        const settled = await waitJob(app.url, slow.data.job.id);
        assert.equal(settled.state, 'cancelled');
        assert.equal(settled.error, undefined);
        const unknown = await call(app.url, 'POST', '/audio/jobs/job-aaaaaaaaaaaa/cancel', {});
        assert.equal(unknown.status, 404);
        const unsafe = await call(app.url, 'POST', '/audio/jobs/..%2Fetc/cancel', {});
        assert.equal(unsafe.status, 404);
        await call(app.url, 'POST', `/audio/jobs/${slow.data.job.id}/discard`, {});
    });

    it('polls your own audio service, with private addresses only for admins', async () => {
        setAudioProviderTestHooks({ baseUrls: { elevenlabs: mock.base, stability: mock.base }, allowPrivate: false });
        const saved = await call(app.url, 'PUT', '/audio/providers/generic-http/key', { url: `${mock.base}/custom`, key: CUSTOM_KEY });
        assert.equal(saved.status, 200, JSON.stringify(saved.data));
        const custom = saved.data.providers.find(item => item.id === 'generic-http');
        assert.equal(custom.url, `${mock.base}/custom`);
        assert.equal(custom.hasKey, true);

        const blocked = await call(app.url, 'POST', '/audio/generate', { provider: 'generic-http', kind: 'music', description: 'march' });
        const refused = await waitJob(app.url, blocked.data.job.id);
        assert.equal(refused.state, 'failed');
        assert.match(refused.error, /points at an address this server does not allow/);
        await call(app.url, 'POST', `/audio/jobs/${refused.id}/discard`, {});

        const admin = { headers: { 'x-test-admin': '1' } };
        const started = await call(app.url, 'POST', '/audio/generate', { provider: 'generic-http', kind: 'music', description: 'march', seconds: 20, loop: true }, admin);
        assert.equal(started.status, 202);
        const job = await waitJob(app.url, started.data.job.id);
        assert.equal(job.state, 'ready', JSON.stringify(job));
        assert.equal(job.mime, 'audio/ogg');
        assert.ok(mock.pollCount() >= 3, 'the job was polled until done');
        const posted = mock.seen.find(item => item.path === '/custom' && item.body?.prompt === 'march');
        assert.deepEqual(posted.body, { kind: 'music', prompt: 'march', seconds: 20, loop: true });
        assert.equal(posted.headers.authorization, `Bearer ${CUSTOM_KEY}`);
        const polled = mock.seen.filter(item => item.path === '/custom/remote-1');
        assert.ok(polled.length >= 3);
        assert.ok(polled.every(item => item.headers.authorization === `Bearer ${CUSTOM_KEY}`));
        await call(app.url, 'POST', `/audio/jobs/${job.id}/discard`, {});

        const inline = await call(app.url, 'POST', '/audio/generate', { provider: 'generic-http', kind: 'sfx', description: 'inline chime' }, admin);
        assert.equal((await waitJob(app.url, inline.data.job.id)).state, 'ready');
        await call(app.url, 'POST', `/audio/jobs/${inline.data.job.id}/discard`, {});

        const failing = await call(app.url, 'POST', '/audio/generate', { provider: 'generic-http', kind: 'sfx', description: 'fails often' }, admin);
        const failed = await waitJob(app.url, failing.data.job.id);
        assert.equal(failed.state, 'failed');
        assert.match(failed.error, /Your audio service could not make it: quota .*gone/);
        assert.ok(!failed.error.includes(CUSTOM_KEY), failed.error);
        await call(app.url, 'POST', `/audio/jobs/${failed.id}/discard`, {});

        const huge = await call(app.url, 'POST', '/audio/generate', { provider: 'generic-http', kind: 'music', description: 'huge choir' }, admin);
        const tooBig = await waitJob(app.url, huge.data.job.id);
        assert.equal(tooBig.state, 'failed');
        assert.match(tooBig.error, /larger than 24 MB/);
        await call(app.url, 'POST', `/audio/jobs/${tooBig.id}/discard`, {});
    });

    it('sweeps previews older than a day', async () => {
        const started = await call(app.url, 'POST', '/audio/generate', { provider: 'elevenlabs-sfx', kind: 'sfx', description: 'old chime' });
        const job = await waitJob(app.url, started.data.job.id);
        assert.equal(job.state, 'ready', JSON.stringify(job));
        const dir = path.join(baseRoot, 'alice', 'boxes-and-kitties', 'runtime', 'audio-previews');
        const files = fs.readdirSync(dir).filter(name => name.startsWith(job.id));
        assert.equal(files.length, 2, 'audio and its note');
        const old = (Date.now() - PREVIEW_TTL_MS - 60_000) / 1000;
        for (const name of files) fs.utimesSync(path.join(dir, name), old, old);
        const listed = await call(app.url, 'GET', '/audio/jobs');
        assert.equal(listed.headers.get('cache-control'), 'no-store');
        assert.ok(!listed.data.jobs.some(item => item.id === job.id));
        assert.equal(fs.readdirSync(dir).filter(name => name.startsWith(job.id)).length, 0);
    });

    it('keeps every key out of replies and Boxes & Kitties files', () => {
        const keys = [ELEVEN_KEY, STABILITY_KEY, CUSTOM_KEY, 'sk-wrong-key-0000'];
        assert.ok(replies.length > 20);
        for (const reply of replies) {
            for (const key of keys) assert.ok(!reply.includes(key), `a reply leaked ${key}`);
        }
        for (const file of filesUnder(path.join(baseRoot, 'alice', 'boxes-and-kitties'))) {
            const text = fs.readFileSync(file).toString('latin1');
            for (const key of keys) assert.ok(!text.includes(key), `${file} holds a key`);
        }
    });
});
