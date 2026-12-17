import '../src/fetch-patch.js';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import express from 'express';

import { router, useBodyParsers } from '../src/endpoints/boxes-and-kitties.js';
import * as bk from '../src/boxes-and-kitties/service.js';
import { SPOTIFY_SECRET, checkOrigin, returnParams, setSpotifyTestHooks } from '../src/boxes-and-kitties/audio/spotify.js';
import { normaliseSlot } from '../public/scripts/boxes-and-kitties/shared/audio-assign.js';
import { parseSpotifyLink, spotifyEmbedUrl, spotifyOpenUrl } from '../public/scripts/boxes-and-kitties/shared/spotify-uri.js';
import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(new URL('../default/config.yaml', import.meta.url).pathname);

const { getAllSecrets, readSecret, stripNeverExportedSecrets, writeSecret } = await import('../src/endpoints/secrets.js');

const CLIENT_ID = '0123456789abcdef0123456789abcdef';
const TRACK = '4uLU6hMCjMI75M1A2tKUQC';
const PLAYLIST = '37i9dQZF1DXcBWIGoYBM5M';
const REFRESH = 'refresh-secret-7781';
const ROTATED = 'refresh-rotated-9902';
const ACCESS = 'access-secret-4410';

function startSpotify() {
    const seen = [];
    const mock = { premium: true, devices: [{ id: 'kitchen-1', name: 'Kitchen speaker', type: 'Speaker', is_active: true, supports_volume: true, volume_percent: 70 }], playStatus: 204, rotate: false, revoked: false, retryAfter: 0 };
    const server = http.createServer((req, res) => {
        const chunks = [];
        req.on('data', chunk => chunks.push(chunk));
        req.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            const url = new URL(req.url, 'http://mock');
            seen.push({ method: req.method, path: url.pathname, query: url.searchParams, headers: req.headers, text });
            const json = (status, value, headers = {}) => {
                res.writeHead(status, { 'content-type': 'application/json', ...headers });
                res.end(value === undefined ? '' : JSON.stringify(value));
            };
            if (url.pathname === '/api/token') {
                const form = new URLSearchParams(text);
                if (form.get('grant_type') === 'authorization_code') {
                    const verifier = form.get('code_verifier') ?? '';
                    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
                    if (form.get('code') !== 'good-code' || challenge !== mock.challenge || form.get('client_id') !== CLIENT_ID) return json(400, { error: 'invalid_grant' });
                    return json(200, { access_token: ACCESS, refresh_token: REFRESH, expires_in: 3600 });
                }
                if (mock.revoked) return json(400, { error: 'invalid_grant' });
                return json(200, { access_token: ACCESS, expires_in: 3600, ...(mock.rotate ? { refresh_token: ROTATED } : {}) });
            }
            if (req.headers.authorization !== `Bearer ${ACCESS}`) return json(401, { error: { status: 401 } });
            if (mock.retryAfter) return json(429, { error: { status: 429 } }, { 'retry-after': String(mock.retryAfter) });
            if (url.pathname === '/v1/me') return json(200, { display_name: 'Wren', product: mock.premium ? 'premium' : 'free' });
            if (url.pathname === '/v1/me/player/devices') return json(200, { devices: mock.devices });
            if (url.pathname === '/v1/me/player/play') return json(mock.playStatus, mock.playStatus === 204 ? undefined : { error: { status: mock.playStatus } });
            if (url.pathname === '/v1/me/player/pause') return json(204);
            if (url.pathname === '/v1/me/player/volume') return json(204);
            return json(404, { error: 'missing' });
        });
    });
    return new Promise(resolve => {
        server.listen(0, '127.0.0.1', () => resolve({ server, seen, mock, base: `http://127.0.0.1:${server.address().port}` }));
    });
}

function startApp(baseRoot) {
    const app = express();
    useBodyParsers(app);
    app.use((req, _res, next) => {
        const account = String(req.headers['x-test-account'] || 'alice');
        const dir = path.join(baseRoot, account);
        fs.mkdirSync(dir, { recursive: true });
        req.user = { profile: { handle: account, admin: false }, directories: { root: dir } };
        next();
    });
    app.use('/api/boxes-and-kitties', router);
    return new Promise(resolve => {
        const server = app.listen(0, '127.0.0.1', () => resolve({ server, origin: `http://127.0.0.1:${server.address().port}`, url: `http://127.0.0.1:${server.address().port}/api/boxes-and-kitties` }));
    });
}

const replies = [];

async function call(url, method, route, body, { account = 'alice', headers = {} } = {}) {
    const response = await fetch(`${url}${route}`, {
        method,
        redirect: 'manual',
        headers: { 'x-test-account': account, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const type = response.headers.get('content-type') || '';
    const text = await response.text();
    replies.push(text);
    return { status: response.status, data: type.includes('json') ? JSON.parse(text) : text, headers: response.headers };
}

describe('Spotify links', () => {
    it('reads track, playlist and album links and spotify: addresses only', () => {
        assert.deepEqual(parseSpotifyLink(`https://open.spotify.com/track/${TRACK}?si=abc`), { kind: 'track', id: TRACK, uri: `spotify:track:${TRACK}` });
        assert.deepEqual(parseSpotifyLink(`https://open.spotify.com/intl-de/playlist/${PLAYLIST}`), { kind: 'playlist', id: PLAYLIST, uri: `spotify:playlist:${PLAYLIST}` });
        assert.equal(parseSpotifyLink(`spotify:album:${TRACK}`).kind, 'album');
        for (const bad of [
            `http://open.spotify.com/track/${TRACK}`,
            `https://open.spotify.com.evil.test/track/${TRACK}`,
            `https://user@open.spotify.com/track/${TRACK}`,
            `https://open.spotify.com:8443/track/${TRACK}`,
            `https://open.spotify.com/artist/${TRACK}`,
            `https://open.spotify.com/track/${TRACK.slice(1)}`,
            `spotify:show:${TRACK}`,
            'javascript:alert(1)',
            '',
            42,
        ]) assert.equal(parseSpotifyLink(bad), null, String(bad));
        assert.equal(spotifyEmbedUrl(`spotify:track:${TRACK}`), `https://open.spotify.com/embed/track/${TRACK}`);
        assert.equal(spotifyOpenUrl(`spotify:playlist:${PLAYLIST}`), `https://open.spotify.com/playlist/${PLAYLIST}`);
    });

    it('stores Spotify slots for music moods only', () => {
        const slot = { type: 'spotify', uri: `spotify:track:${TRACK}`, kind: 'track', name: '  Rainy   quay  ' };
        assert.deepEqual(normaliseSlot(slot, 'music'), { type: 'spotify', uri: `spotify:track:${TRACK}`, kind: 'track', name: 'Rainy quay' });
        assert.equal(normaliseSlot(slot, 'sfx'), null);
        assert.equal(normaliseSlot({ ...slot, kind: 'album' }, 'music'), null);
        assert.equal(normaliseSlot({ ...slot, url: 'https://evil.test' }, 'music'), null);
    });

    it('accepts only the page origin or a loopback address for the sign-in callback', () => {
        assert.equal(checkOrigin('https://cats.example', 'https://cats.example'), 'https://cats.example');
        assert.equal(checkOrigin('http://127.0.0.1:8000', 'http://192.168.1.5:8000'), 'http://127.0.0.1:8000');
        assert.equal(checkOrigin('http://localhost:8000', 'http://localhost:8000'), null);
        assert.equal(checkOrigin('https://evil.test', 'https://cats.example'), null);
        assert.equal(checkOrigin('https://cats.example/path', 'https://cats.example'), null);
        assert.equal(returnParams('https://evil.test/elsewhere?code=a&state=b'), null);
        assert.deepEqual(returnParams('http://127.0.0.1:8000/api/boxes-and-kitties/spotify/callback?code=a&state=b'), { code: 'a', state: 'b', error: '' });
    });
});

describe('Spotify sign-in and Spotify Connect', () => {
    let baseRoot;
    let app;
    let spotify;
    const dirs = account => ({ root: path.join(baseRoot, account) });

    async function configure(account = 'alice', clientId = CLIENT_ID) {
        const current = await call(app.url, 'GET', '/settings', undefined, { account });
        const saved = await call(app.url, 'PUT', '/settings', { revision: current.data.revision, patch: { audio: { spotifyClientId: clientId } } }, { account });
        assert.equal(saved.status, 200, JSON.stringify(saved.data));
    }

    async function connect(account = 'alice') {
        const started = await call(app.url, 'POST', '/spotify/auth/start', { origin: app.origin }, { account, headers: { origin: app.origin } });
        assert.equal(started.status, 200, JSON.stringify(started.data));
        const authorise = new URL(started.data.url);
        spotify.mock.challenge = authorise.searchParams.get('code_challenge');
        return { authorise, started };
    }

    before(async () => {
        baseRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-spotify-'));
        spotify = await startSpotify();
        app = await startApp(baseRoot);
    });

    beforeEach(() => {
        setSpotifyTestHooks({ accountsBase: spotify.base, apiBase: spotify.base });
        Object.assign(spotify.mock, { premium: true, playStatus: 204, rotate: false, revoked: false, retryAfter: 0 });
        spotify.mock.devices = [{ id: 'kitchen-1', name: 'Kitchen speaker', type: 'Speaker', is_active: true, supports_volume: true, volume_percent: 70 }];
    });

    after(async () => {
        setSpotifyTestHooks({});
        spotify.server.closeAllConnections?.();
        await new Promise(resolve => spotify.server.close(resolve));
        app.server.closeAllConnections?.();
        await new Promise(resolve => app.server.close(resolve));
        await bk.testing.idle();
        bk.testing.restart();
        fs.rmSync(baseRoot, { recursive: true, force: true });
        for (const reply of replies) {
            for (const secret of [REFRESH, ROTATED, ACCESS]) assert.equal(reply.includes(secret), false, `a reply leaked ${secret}`);
        }
    });

    it('asks for a Client ID first and refuses localhost callbacks', async () => {
        const status = await call(app.url, 'GET', '/spotify/status', undefined, { account: 'nobody' });
        assert.equal(status.data.state, 'not-configured');
        assert.equal(status.headers.get('cache-control'), 'no-store');
        const start = await call(app.url, 'POST', '/spotify/auth/start', { origin: app.origin }, { account: 'nobody', headers: { origin: app.origin } });
        assert.equal(start.status, 409);
        await configure('bob');
        const local = await call(app.url, 'POST', '/spotify/auth/start', { origin: 'http://localhost:8000' }, { account: 'bob', headers: { origin: 'http://localhost:8000' } });
        assert.equal(local.status, 400);
        assert.match(local.data.message, /127\.0\.0\.1:8000/);
        const bad = await call(app.url, 'PUT', '/settings', { revision: 999, patch: { audio: { spotifyClientId: 'not a client id' } } }, { account: 'bob' });
        assert.equal(bad.status, 400);
    });

    it('connects with PKCE, keeps the refresh token on the server and plays on Spotify Connect', async () => {
        await configure();
        const { authorise, started } = await connect();
        assert.equal(authorise.pathname, '/authorize');
        assert.equal(authorise.searchParams.get('code_challenge_method'), 'S256');
        assert.equal(authorise.searchParams.get('client_id'), CLIENT_ID);
        assert.equal(authorise.searchParams.get('redirect_uri'), `${app.origin}/api/boxes-and-kitties/spotify/callback`);
        assert.equal(started.data.redirectUri, `${app.origin}/api/boxes-and-kitties/spotify/callback`);
        assert.equal(authorise.searchParams.get('scope'), 'user-read-playback-state user-modify-playback-state user-read-currently-playing');

        const forged = await call(app.url, 'GET', '/spotify/callback?code=good-code&state=forged&error=<script>');
        assert.equal(forged.status, 400);
        assert.equal(forged.data.includes('<script>'), false);
        assert.equal(forged.headers.get('content-security-policy'), 'default-src \'none\'');

        const state = authorise.searchParams.get('state');
        const stolen = await call(app.url, 'GET', `/spotify/callback?code=good-code&state=${state}`, undefined, { account: 'mallory' });
        assert.equal(stolen.status, 400, 'a sign-in started by one account cannot finish in another');

        const { authorise: again } = await connect();
        const done = await call(app.url, 'GET', `/spotify/callback?code=good-code&state=${again.searchParams.get('state')}`);
        assert.equal(done.status, 200);
        assert.match(done.data, /Spotify is connected/);
        assert.equal(readSecret(dirs('alice'), SPOTIFY_SECRET), REFRESH);
        assert.equal(Object.hasOwn(getAllSecrets(dirs('alice')), SPOTIFY_SECRET), false);

        const replay = await call(app.url, 'GET', `/spotify/callback?code=good-code&state=${again.searchParams.get('state')}`);
        assert.equal(replay.status, 400, 'a state works once');

        const status = await call(app.url, 'GET', '/spotify/status');
        assert.deepEqual({ ...status.data, devices: status.data.devices.length }, {
            configured: true, connected: true, premium: true, displayName: 'Wren',
            device: { id: 'kitchen-1', name: 'Kitchen speaker', type: 'Speaker', supportsVolume: true, volume: 70 }, devices: 1, state: 'ready',
        });

        const played = await call(app.url, 'POST', '/spotify/play', { uri: `https://open.spotify.com/playlist/${PLAYLIST}`, deviceId: 'kitchen-1' });
        assert.deepEqual(played.data, { ok: true, state: 'playing' });
        const playCall = spotify.seen.findLast(item => item.path === '/v1/me/player/play');
        assert.deepEqual(JSON.parse(playCall.text), { context_uri: `spotify:playlist:${PLAYLIST}` });
        assert.equal(playCall.query.get('device_id'), 'kitchen-1');

        await call(app.url, 'POST', '/spotify/play', { uri: `spotify:track:${TRACK}` });
        assert.deepEqual(JSON.parse(spotify.seen.findLast(item => item.path === '/v1/me/player/play').text), { uris: [`spotify:track:${TRACK}`] });

        const volume = await call(app.url, 'POST', '/spotify/volume', { percent: 40, deviceId: 'kitchen-1' });
        assert.equal(volume.data.ok, true);
        assert.equal(spotify.seen.findLast(item => item.path === '/v1/me/player/volume').query.get('volume_percent'), '40');
        assert.equal((await call(app.url, 'POST', '/spotify/pause', {})).data.ok, true);

        const evil = await call(app.url, 'POST', '/spotify/play', { uri: 'https://evil.test/track/x' });
        assert.equal(evil.status, 400);
        assert.equal((await call(app.url, 'POST', '/spotify/volume', { percent: 140 })).status, 400);
        assert.equal((await call(app.url, 'POST', '/spotify/play', { uri: `spotify:track:${TRACK}`, deviceId: '../x' })).status, 400);
    });

    it('reports no device, Free accounts and rate limits instead of failing', async () => {
        spotify.mock.playStatus = 404;
        assert.deepEqual((await call(app.url, 'POST', '/spotify/play', { uri: `spotify:track:${TRACK}` })).data, { ok: false, state: 'no-device' });
        spotify.mock.playStatus = 403;
        assert.deepEqual((await call(app.url, 'POST', '/spotify/play', { uri: `spotify:track:${TRACK}` })).data, { ok: false, state: 'no-premium' });
        spotify.mock.devices = [];
        assert.equal((await call(app.url, 'GET', '/spotify/status')).data.state, 'no-device');
        spotify.mock.premium = false;
        assert.equal((await call(app.url, 'GET', '/spotify/status')).data.state, 'no-premium');
        spotify.mock.retryAfter = 7;
        const busy = await call(app.url, 'POST', '/spotify/play', { uri: `spotify:track:${TRACK}` });
        assert.deepEqual(busy.data, { ok: false, state: 'rate-limited', retryAfter: 7 });
    });

    it('saves a rotated refresh token and disconnects when Spotify revokes it', async () => {
        setSpotifyTestHooks({ accountsBase: spotify.base, apiBase: spotify.base });
        spotify.mock.rotate = true;
        assert.equal((await call(app.url, 'GET', '/spotify/status')).data.state, 'ready');
        assert.equal(readSecret(dirs('alice'), SPOTIFY_SECRET), ROTATED);
        setSpotifyTestHooks({ accountsBase: spotify.base, apiBase: spotify.base });
        spotify.mock.revoked = true;
        const status = await call(app.url, 'GET', '/spotify/status');
        assert.equal(status.data.state, 'disconnected');
        assert.equal(status.data.connected, false);
        assert.equal(readSecret(dirs('alice'), SPOTIFY_SECRET), '');
    });

    it('signs in by pasting the return address and disconnects cleanly', async () => {
        const { authorise } = await connect();
        const pasted = `http://127.0.0.1:8000/api/boxes-and-kitties/spotify/callback?code=good-code&state=${authorise.searchParams.get('state')}`;
        const finished = await call(app.url, 'POST', '/spotify/auth/finish', { address: pasted });
        assert.deepEqual(finished.data, { connected: true });
        assert.equal(readSecret(dirs('alice'), SPOTIFY_SECRET), REFRESH);
        const gone = await call(app.url, 'POST', '/spotify/disconnect', {});
        assert.deepEqual(gone.data, { connected: false });
        assert.equal(readSecret(dirs('alice'), SPOTIFY_SECRET), '');
        assert.equal((await call(app.url, 'GET', '/spotify/status')).data.state, 'disconnected');
        const secrets = JSON.parse(fs.readFileSync(path.join(baseRoot, 'alice', 'secrets.json'), 'utf8'));
        assert.equal(Object.hasOwn(secrets, SPOTIFY_SECRET), false);
    });

    it('never lets the secrets routes read or write the Spotify token', async () => {
        writeSecret(dirs('carol'), SPOTIFY_SECRET, REFRESH);
        writeSecret(dirs('carol'), 'api_key_openai', 'sk-kept');
        const raw = fs.readFileSync(path.join(baseRoot, 'carol', 'secrets.json'));
        const stripped = JSON.parse(stripNeverExportedSecrets(raw, baseRoot).toString('utf8'));
        assert.equal(Object.hasOwn(stripped, SPOTIFY_SECRET), false);
        assert.equal(stripped.api_key_openai[0].value, 'sk-kept');
        const flat = Buffer.from('{"api":"private"}');
        assert.equal(stripNeverExportedSecrets(flat, baseRoot), flat);
    });
});
