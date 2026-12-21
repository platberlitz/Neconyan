import '../src/fetch-patch.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, describe, it, test } from 'node:test';
import express from 'express';

import { router, useBodyParsers } from '../src/endpoints/boxes-and-kitties.js';
import * as bk from '../src/boxes-and-kitties/service.js';
import { setAudioProviderTestHooks } from '../src/boxes-and-kitties/audio/providers.js';
import { setVoiceTestLimits, voiceSpeakerKey } from '../src/boxes-and-kitties/audio/voice.js';
import { setVoiceCacheLimit, voiceCacheDir, voiceCacheKey, voiceCacheSize, writeVoiceCache } from '../src/boxes-and-kitties/audio/voice-cache.js';
import { setConfigFilePath } from '../src/util.js';
import { fixture } from './roleplay-transactions-fixture.js';

setConfigFilePath(new URL('../default/config.yaml', import.meta.url).pathname);

const { initialiseRoleplayAccount } = await import('../src/roleplay-store.js');
const { captureAccountReset } = await import('../src/operations/account-reset.js');
const { retainUploadedArchive } = await import('../src/operations/input-files.js');
const { captureAccountBackup } = await import('../src/operations/account-backup.js');
const { captureAccountImport } = await import('../src/operations/account-import.js');
const { admitOperation, readOperation } = await import('../src/operations/store.js');
const { runOperation } = await import('../src/operations/jobs.js');
const { openSavedBinary } = await import('../src/operations/binary-files.js');

const MP3 = Buffer.concat([Buffer.from('ID3\u0004\u0000\u0000\u0000\u0000\u0000\u0000', 'latin1'), Buffer.from([0xFF, 0xFB, 0x90, 0x64]), Buffer.alloc(4000, 7)]);
const ELEVEN_KEY = 'sk-eleven-voice-5521';
const OPENAI_KEY = 'sk-openai-voice-8830';
const CUSTOM_KEY = 'custom-voice-secret-6614';

function startProviders() {
    const seen = [];
    const server = http.createServer((req, res) => {
        const chunks = [];
        req.on('data', chunk => chunks.push(chunk));
        req.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            let body = null;
            try {
                body = JSON.parse(text);
            } catch {
                body = null;
            }
            const url = new URL(req.url, 'http://mock');
            seen.push({ method: req.method, path: url.pathname, query: url.search, headers: req.headers, body });
            const json = (status, value) => {
                res.writeHead(status, { 'content-type': 'application/json' });
                res.end(JSON.stringify(value));
            };
            const audio = () => {
                res.writeHead(200, { 'content-type': 'audio/mpeg', 'content-length': MP3.length });
                res.end(MP3);
            };
            if (url.pathname === '/v1/voices') {
                if (req.headers['xi-api-key'] !== ELEVEN_KEY) return json(401, { detail: 'no' });
                return json(200, { voices: [{ voice_id: 'mine-1', name: 'My cloned voice' }, { voice_id: 'mine-2', name: 'Second' }] });
            }
            if (url.pathname.startsWith('/v1/text-to-speech/')) {
                if (req.headers['xi-api-key'] !== ELEVEN_KEY) return json(401, { detail: `Invalid key ${req.headers['xi-api-key']}` });
                if (String(body?.text).includes('leak')) return json(400, { detail: `quota spent for ${ELEVEN_KEY}` });
                return audio();
            }
            if (url.pathname === '/v1/audio/speech') {
                if (req.headers.authorization !== `Bearer ${OPENAI_KEY}`) return json(401, { error: { message: 'bad key' } });
                return audio();
            }
            if (url.pathname === '/tts') return audio();
            return json(404, { error: 'missing' });
        });
    });
    return new Promise(resolve => {
        server.listen(0, '127.0.0.1', () => resolve({ server, seen, base: `http://127.0.0.1:${server.address().port}` }));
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
        const server = app.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}/api/boxes-and-kitties` }));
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

const ttsCalls = seen => seen.filter(item => item.path.startsWith('/v1/text-to-speech/') || item.path === '/v1/audio/speech' || item.path === '/tts');

describe('Boxes & Kitties voices', () => {
    let baseRoot;
    let app;
    let mock;

    before(async () => {
        baseRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-voice-'));
        mock = await startProviders();
        app = await startApp(baseRoot);
        setAudioProviderTestHooks({ baseUrls: { elevenlabs: mock.base, openai: mock.base }, allowPrivate: true });
    });

    afterEach(() => {
        setAudioProviderTestHooks({ baseUrls: { elevenlabs: mock.base, openai: mock.base }, allowPrivate: true });
        setVoiceTestLimits({});
        setVoiceCacheLimit();
    });

    after(async () => {
        setAudioProviderTestHooks({});
        setVoiceTestLimits({});
        mock.server.closeAllConnections?.();
        await new Promise(resolve => mock.server.close(resolve));
        app.server.closeAllConnections?.();
        await new Promise(resolve => app.server.close(resolve));
        await bk.testing.idle();
        bk.testing.restart();
        fs.rmSync(baseRoot, { recursive: true, force: true });
        for (const reply of replies) {
            for (const key of [ELEVEN_KEY, OPENAI_KEY, CUSTOM_KEY]) assert.equal(reply.includes(key), false, 'no reply ever carries a key');
        }
    });

    it('normalises speaker keys and strips GM revisions', () => {
        assert.equal(voiceSpeakerKey('gm:beau:3'), 'gm:beau');
        assert.equal(voiceSpeakerKey('GM:Mecha-Kris'), 'gm:mecha-kris');
        assert.equal(voiceSpeakerKey('party:wren'), 'party:wren');
        assert.equal(voiceSpeakerKey('narrator'), 'narrator');
        assert.equal(voiceSpeakerKey('host:anything'), '');
        assert.equal(voiceSpeakerKey('npc:'), '');
    });

    it('starts Off with no service and offers browser voices', async () => {
        const fresh = await call(app.url, 'GET', '/voices', undefined, { account: 'fresh' });
        assert.equal(fresh.status, 200);
        assert.equal(fresh.data.active.mode, 'off');
        assert.equal(fresh.data.active.provider, '');
        assert.equal(fresh.data.sample, 'Well met. Shall we begin?');
        assert.deepEqual(fresh.data.providers.map(item => item.id), ['elevenlabs', 'openai', 'custom', 'system', 'kokoro']);
        assert.ok(fresh.data.providers.every(item => !('key' in item)));
        const speak = await call(app.url, 'POST', '/voice/speak', { speakerKey: 'pc', text: 'Hello there.' }, { account: 'fresh' });
        assert.equal(speak.status, 400);
        assert.equal(speak.data.error, 'no_voice_service');
    });

    it('stores the key only in secrets.json and defaults to Tap to speak', async () => {
        const saved = await call(app.url, 'PUT', '/voices', { keyFor: 'elevenlabs', key: ELEVEN_KEY });
        assert.equal(saved.status, 200);
        const eleven = saved.data.providers.find(item => item.id === 'elevenlabs');
        assert.equal(eleven.hasKey, true);
        assert.equal(saved.data.active.provider, 'elevenlabs');
        assert.equal(saved.data.active.mode, 'tap');
        const secrets = fs.readFileSync(path.join(baseRoot, 'alice', 'secrets.json'), 'utf8');
        assert.ok(secrets.includes(ELEVEN_KEY));
        const voices = fs.readFileSync(path.join(baseRoot, 'alice', 'boxes-and-kitties', 'voices.json'), 'utf8');
        assert.equal(voices.includes(ELEVEN_KEY), false);
        const listed = await call(app.url, 'GET', '/voices/elevenlabs/list');
        assert.deepEqual(listed.data.voices.map(item => item.id), ['mine-1', 'mine-2']);
        const auto = await call(app.url, 'PUT', '/voices', { mode: 'auto' });
        assert.equal(auto.data.active.mode, 'auto');
        const bad = await call(app.url, 'PUT', '/voices', { mode: 'loud' });
        assert.equal(bad.status, 400);
    });

    it('speaks each speaker with their own voice and caches lines on disk', async () => {
        mock.seen.length = 0;
        const beau = await call(app.url, 'POST', '/voice/speak', { speakerKey: 'gm:beau:4', text: 'Well met, traveller.' });
        assert.equal(beau.status, 200);
        assert.equal(beau.headers.get('content-type'), 'audio/mpeg');
        assert.equal(beau.headers.get('x-bk-voice-cache'), 'miss');
        assert.ok(beau.data.equals(MP3));
        assert.equal(ttsCalls(mock.seen).at(-1).path, '/v1/text-to-speech/pNInz6obpgDQGcFmaJgB');
        assert.equal(ttsCalls(mock.seen).at(-1).body.text, 'Well met, traveller.');

        const again = await call(app.url, 'POST', '/voice/speak', { speakerKey: 'gm:beau', text: 'Well met,   traveller.' });
        assert.equal(again.headers.get('x-bk-voice-cache'), 'hit');
        assert.equal(ttsCalls(mock.seen).length, 1);
        const dir = voiceCacheDir(path.join(baseRoot, 'alice'));
        assert.ok(dir.startsWith(path.join(baseRoot, '_cache', 'boxes-and-kitties', 'voice')));
        assert.equal(fs.readdirSync(dir).filter(name => name.endsWith('.mp3')).length, 1);

        await call(app.url, 'POST', '/voice/speak', { speakerKey: 'gm:bella', text: 'Hello.' });
        assert.equal(ttsCalls(mock.seen).at(-1).path, '/v1/text-to-speech/EXAVITQu4vr4xnSDxMaL');

        const mapped = await call(app.url, 'PUT', '/voices', { entries: { 'npc:mara': { provider: 'elevenlabs', voiceId: 'mine-2', name: 'Second' }, narrator: { provider: 'elevenlabs', voiceId: 'mine-1' } } });
        assert.equal(mapped.status, 200);
        assert.equal(mapped.data.account.entries['npc:mara'].voiceId, 'mine-2');
        await call(app.url, 'POST', '/voice/speak', { speakerKey: 'npc:mara', text: 'Lanterns, please.' });
        assert.equal(ttsCalls(mock.seen).at(-1).path, '/v1/text-to-speech/mine-2');
        await call(app.url, 'POST', '/voice/speak', { speakerKey: 'gm:beau', narrator: true, text: 'The tunnel narrows.' });
        assert.equal(ttsCalls(mock.seen).at(-1).path, '/v1/text-to-speech/mine-1');

        await call(app.url, 'POST', '/voice/speak', { speakerKey: 'party:wren', text: 'First.' });
        const first = ttsCalls(mock.seen).at(-1).path;
        await call(app.url, 'POST', '/voice/speak', { speakerKey: 'party:wren', text: 'Second.' });
        assert.equal(ttsCalls(mock.seen).at(-1).path, first, 'an unmapped speaker keeps one steady voice');
    });

    it('lets a campaign override account voices behind a revision guard', async () => {
        const started = await bk.beginCampaign(path.join(baseRoot, 'alice'), {
            scenarioId: 'the-lantern-below', tier: 'alley-cat', length: 'standard', character: { name: 'Pip', archetype: 'scout' }, accept: true,
        });
        await bk.testing.idle();
        const id = started.body?.campaign?.id || started.campaign?.id;
        assert.ok(id);
        const empty = await call(app.url, 'GET', `/campaigns/${id}/voices`);
        assert.equal(empty.data.campaign.revision, 0);
        const put = await call(app.url, 'PUT', `/campaigns/${id}/voices`, { revision: 0, entries: { 'npc:mara': { provider: 'elevenlabs', voiceId: 'mine-1' } } });
        assert.equal(put.status, 200);
        assert.equal(put.data.campaign.revision, 1);
        const stale = await call(app.url, 'PUT', `/campaigns/${id}/voices`, { revision: 0, entries: {} });
        assert.equal(stale.status, 409);
        assert.equal(stale.data.error, 'voices_conflict');
        mock.seen.length = 0;
        await call(app.url, 'POST', '/voice/speak', { campaignId: id, speakerKey: 'npc:mara', text: 'Campaign line.' });
        assert.equal(ttsCalls(mock.seen).at(-1).path, '/v1/text-to-speech/mine-1');
        const listed = await call(app.url, 'GET', `/voices?campaign=${id}`);
        assert.equal(listed.data.campaign.entries['npc:mara'].voiceId, 'mine-1');
    });

    it('hides keys in provider errors and caps text and request rates', async () => {
        const leak = await call(app.url, 'POST', '/voice/speak', { speakerKey: 'pc', text: 'Please leak the key.' });
        assert.equal(leak.status, 502);
        assert.equal(JSON.stringify(leak.data).includes(ELEVEN_KEY), false);
        const long = await call(app.url, 'POST', '/voice/speak', { speakerKey: 'pc', text: 'a'.repeat(601) });
        assert.equal(long.status, 400);
        assert.equal(long.data.error, 'bad_text');
        const huge = await call(app.url, 'POST', '/voice/speak', { speakerKey: 'pc', text: 'a'.repeat(1300) });
        assert.equal(huge.status, 400);
        setVoiceTestLimits({ calls: 2 });
        assert.equal((await call(app.url, 'POST', '/voice/speak', { speakerKey: 'pc', text: 'Rate one.' })).status, 200);
        assert.equal((await call(app.url, 'POST', '/voice/speak', { speakerKey: 'pc', text: 'Rate two.' })).status, 200);
        const busy = await call(app.url, 'POST', '/voice/speak', { speakerKey: 'pc', text: 'Rate three.' });
        assert.equal(busy.status, 429);
        assert.equal(busy.data.error, 'voice_busy');
        assert.equal((await call(app.url, 'POST', '/voice/speak', { speakerKey: 'pc', text: 'Rate one.' })).headers.get('x-bk-voice-cache'), 'hit');
    });

    it('speaks OpenAI voices with a bearer key', async () => {
        await call(app.url, 'PUT', '/voices', { keyFor: 'openai', key: OPENAI_KEY, provider: 'openai' });
        mock.seen.length = 0;
        const spoken = await call(app.url, 'POST', '/voice/speak', { speakerKey: 'gm:mecha-kris', text: 'Systems ready.' });
        assert.equal(spoken.status, 200);
        const sent = ttsCalls(mock.seen).at(-1);
        assert.equal(sent.path, '/v1/audio/speech');
        assert.equal(sent.body.voice, 'echo');
        assert.equal(sent.body.response_format, 'mp3');
        await call(app.url, 'PUT', '/voices', { provider: 'elevenlabs' });
    });

    it('guards custom voice addresses against private hosts', async () => {
        const account = 'custom-user';
        for (const url of ['file:///etc/passwd', 'ftp://example.com/tts', 'not a link']) {
            const refused = await call(app.url, 'PUT', '/voices', { custom: { url } }, { account });
            assert.equal(refused.status, 400, url);
        }
        const saved = await call(app.url, 'PUT', '/voices', {
            provider: 'custom', keyFor: 'custom', key: CUSTOM_KEY, custom: { url: `${mock.base}/tts`, model: 'kitten-tts', voices: 'amber, slate' },
        }, { account });
        assert.equal(saved.status, 200);
        const custom = saved.data.providers.find(item => item.id === 'custom');
        assert.deepEqual(custom.voices, ['amber', 'slate']);
        assert.equal(custom.hasKey, true);
        setAudioProviderTestHooks({});
        mock.seen.length = 0;
        const blocked = await call(app.url, 'POST', '/voice/speak', { speakerKey: 'pc', text: 'Knock knock.' }, { account });
        assert.equal(blocked.status, 400);
        assert.equal(blocked.data.error, 'provider_blocked');
        assert.equal(ttsCalls(mock.seen).length, 0, 'a private address is never contacted');
        const admin = await call(app.url, 'POST', '/voice/speak', { speakerKey: 'pc', text: 'Knock knock.' }, { account, headers: { 'x-test-admin': '1' } });
        assert.equal(admin.status, 200);
        const sent = ttsCalls(mock.seen).at(-1);
        assert.equal(sent.headers.authorization, `Bearer ${CUSTOM_KEY}`);
        assert.equal(sent.body.model, 'kitten-tts');
        assert.ok(['amber', 'slate'].includes(sent.body.voice));
    });

    it('keeps the voice cache under its cap and clears it on request', async () => {
        const dir = voiceCacheDir(path.join(baseRoot, 'alice'));
        setVoiceCacheLimit(MP3.length * 2 + 10);
        for (let index = 0; index < 4; index++) writeVoiceCache(dir, voiceCacheKey(['cap', index]), MP3);
        assert.ok(voiceCacheSize(dir) <= MP3.length * 2 + 10);
        const cleared = await call(app.url, 'DELETE', '/voice/cache');
        assert.equal(cleared.data.cleared, true);
        assert.equal(fs.existsSync(dir), false);
    });
});

test('account reset wipes voices.json and the voice cache', async t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-voice-reset-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const base = { owner: 'owner', directories: { root: path.join(directory, 'owner') } };
    fs.mkdirSync(base.directories.root);
    const roleplay = initialiseRoleplayAccount(base);
    await bk.putVoices(base.directories.root, base.directories, { mode: 'auto', entries: { pc: { provider: 'system', voiceId: 'Samantha' } } });
    const voicesFile = path.join(base.directories.root, 'boxes-and-kitties', 'voices.json');
    assert.equal(fs.existsSync(voicesFile), true);
    const cache = voiceCacheDir(base.directories.root);
    writeVoiceCache(cache, voiceCacheKey(['line']), MP3);
    assert.equal(fs.existsSync(cache), true);
    const account = { accountId: roleplay.accountId, dataEpoch: roleplay.dataEpoch };
    const plan = captureAccountReset(base, account, {}, { content: { version: 1, directories: [], files: [] } });
    const accepted = admitOperation(base, account, { key: 'voice-reset', kind: 'account-reset', input: {}, plan, label: 'Reset account' });
    await runOperation({ ...base, job: accepted.job, signal: new AbortController().signal, progress: async () => {} });
    assert.equal(readOperation(base, 'voice-reset').state, 'completed');
    assert.equal(fs.existsSync(voicesFile), false);
    assert.equal(fs.existsSync(cache), false);
    await bk.testing.idle();
    bk.testing.restart();
});

test('full backup and complete import keep voice choices but never the key', async t => {
    const source = fixture(t, false, 'bk-voice-source');
    const sourceBase = { owner: 'bk-voice-source', directories: source.scope.directories };
    fs.writeFileSync(path.join(sourceBase.directories.root, 'settings.json'), '{}');
    const accountRoot = sourceBase.directories.root;
    await bk.putVoices(accountRoot, sourceBase.directories, {
        provider: 'elevenlabs', mode: 'tap', keyFor: 'elevenlabs', key: ELEVEN_KEY,
        entries: { 'gm:beau': { provider: 'elevenlabs', voiceId: 'mine-1', name: 'My cloned voice' } },
    });
    const voicesRel = path.join('boxes-and-kitties', 'voices.json');
    const expected = fs.readFileSync(path.join(accountRoot, voicesRel));

    const backupPlan = captureAccountBackup(sourceBase, source.scope, { handle: sourceBase.owner }, { includeSecrets: false });
    const backup = admitOperation(sourceBase, source.scope, { key: 'bk-voice-backup', kind: 'account-backup', input: {}, plan: backupPlan, label: 'Voice backup' });
    await runOperation({ ...sourceBase, job: backup.job, signal: new AbortController().signal, progress: async () => {} });
    const output = openSavedBinary(sourceBase, 'bk-voice-backup');
    let zipBytes;
    try {
        zipBytes = fs.readFileSync(output.fd);
    } finally {
        fs.closeSync(output.fd);
    }
    assert.equal(zipBytes.includes(Buffer.from(ELEVEN_KEY)), false);
    assert.equal(zipBytes.includes(Buffer.from('secrets.json')), false);

    const target = fixture(t, false, 'bk-voice-target');
    const targetBase = { owner: 'bk-voice-target', directories: target.scope.directories };
    const uploadDir = path.join(path.dirname(targetBase.directories.root), 'upload-zip');
    fs.mkdirSync(uploadDir, { recursive: true });
    const zipPath = path.join(uploadDir, 'account-backup.zip');
    fs.writeFileSync(zipPath, zipBytes);
    const retained = await retainUploadedArchive(targetBase, target.scope, 'bk-voice-import', zipPath);
    const input = { mode: 'zip', inputId: retained.id, content: 'all' };
    const plan = await captureAccountImport(targetBase, target.scope, input, { defaults: { directories: [], files: [] } });
    const accepted = admitOperation(targetBase, target.scope, {
        key: 'bk-voice-import', kind: 'account-import', input, plan, label: 'Voice import', applyTarget: { kind: 'account', id: 'import' },
    });
    await runOperation({ ...targetBase, job: accepted.job, signal: new AbortController().signal, progress: async () => {} });
    assert.equal(readOperation(targetBase, 'bk-voice-import').state, 'completed');
    assert.deepEqual(fs.readFileSync(path.join(targetBase.directories.root, voicesRel)), expected);
    const restored = await bk.getVoices(targetBase.directories.root, targetBase.directories);
    assert.equal(restored.account.entries['gm:beau'].voiceId, 'mine-1');
    assert.equal(restored.providers.find(item => item.id === 'elevenlabs').hasKey, false);
    await bk.testing.idle();
});
