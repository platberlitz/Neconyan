import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import express from 'express';

import { router, useBodyParsers } from '../src/endpoints/boxes-and-kitties.js';
import { testing } from '../src/boxes-and-kitties/service.js';
import { sniffAudio, checkAudioBody, declaredFormat, cleanAudioName } from '../src/boxes-and-kitties/audio/validate.js';
import {
    isAssignmentsPatch,
    normaliseSlot,
    resolveAssignments,
} from '../src/boxes-and-kitties/audio/assign.js';

const MP3 = Buffer.concat([Buffer.from('ID3\u0004\u0000\u0000\u0000\u0000\u0000\u0000', 'latin1'), Buffer.from([0xFF, 0xFB, 0x90, 0x64]), Buffer.alloc(400, 7)]);
const FRAME_MP3 = Buffer.concat([Buffer.alloc(32, 0), Buffer.from([0xFF, 0xFB, 0x90, 0x64]), Buffer.alloc(200, 1)]);
const WAV = Buffer.concat([Buffer.from('RIFF', 'latin1'), Buffer.from([36, 0, 0, 0]), Buffer.from('WAVEfmt ', 'latin1'), Buffer.alloc(200, 0)]);
const OGG = Buffer.concat([Buffer.from('OggS', 'latin1'), Buffer.alloc(200, 2)]);
const M4A = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypM4A ', 'latin1'), Buffer.alloc(200, 3)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), Buffer.alloc(200, 4)]);

function startServer(baseRoot) {
    const app = express();
    useBodyParsers(app);
    app.use((req, _res, next) => {
        const account = String(req.headers['x-test-account'] || 'alice');
        const dir = path.join(baseRoot, account);
        fs.mkdirSync(dir, { recursive: true });
        req.user = { profile: { handle: account }, directories: { root: dir } };
        next();
    });
    app.use('/api/boxes-and-kitties', router);
    return new Promise(resolve => {
        const server = app.listen(0, '127.0.0.1', () => {
            resolve({ server, url: `http://127.0.0.1:${server.address().port}/api/boxes-and-kitties` });
        });
    });
}

async function call(url, method, route, body, { account = 'alice', headers = {} } = {}) {
    const json = body !== undefined && !Buffer.isBuffer(body);
    const response = await fetch(`${url}${route}`, {
        method,
        headers: { 'x-test-account': account, ...(json ? { 'content-type': 'application/json' } : {}), ...headers },
        body: body === undefined ? undefined : (json ? JSON.stringify(body) : body),
    });
    const type = response.headers.get('content-type') || '';
    const data = type.includes('json') ? await response.json() : Buffer.from(await response.arrayBuffer());
    return { status: response.status, data, headers: response.headers };
}

function upload(url, kind, name, bytes, type = 'audio/mpeg', account = 'alice') {
    const query = new URLSearchParams({ kind, name }).toString();
    return call(url, 'PUT', `/audio/library?${query}`, bytes, { account, headers: { 'content-type': type } });
}

async function createCampaign(url, account = 'alice') {
    const created = await call(url, 'POST', '/begin', {
        scenarioId: 'the-lantern-below',
        tier: 'alley-cat',
        length: 'standard',
        character: { name: 'Pip', archetype: 'scout' },
        accept: true,
    }, { account });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    await testing.idle();
    return created.data.campaignId;
}

describe('Boxes & Kitties audio Library checks (pure)', () => {
    it('identifies each format by its first bytes', () => {
        assert.equal(sniffAudio(MP3), 'mp3');
        assert.equal(sniffAudio(FRAME_MP3), 'mp3');
        assert.equal(sniffAudio(WAV), 'wav');
        assert.equal(sniffAudio(OGG), 'ogg');
        assert.equal(sniffAudio(M4A), 'm4a');
        assert.equal(sniffAudio(PNG), '');
        assert.equal(sniffAudio(Buffer.from('ID3')), '', 'too short to judge');
        assert.equal(sniffAudio(Buffer.concat([Buffer.alloc(16), Buffer.from([0xFF, 0xFF, 0xF0, 0x00]), Buffer.alloc(16)])), '', 'an invalid frame header is not MP3');
    });

    it('accepts declared types that agree and refuses the rest', () => {
        assert.equal(declaredFormat('audio/x-m4a'), 'm4a');
        assert.equal(declaredFormat('application/octet-stream'), '');
        assert.equal(declaredFormat('audio/flac'), null);
        assert.throws(() => checkAudioBody(Buffer.alloc(0), { kind: 'sfx' }), { code: 'empty_audio' });
        assert.throws(() => checkAudioBody(WAV, { kind: 'sfx', contentType: 'audio/mpeg' }), { code: 'mime_mismatch' });
        assert.throws(() => checkAudioBody(PNG, { kind: 'sfx', contentType: '' }), { code: 'not_audio' });
        assert.throws(() => checkAudioBody(MP3, { kind: 'sfx', contentType: 'audio/flac' }), { code: 'bad_audio_type' });
        assert.throws(() => checkAudioBody(Buffer.concat([MP3, Buffer.alloc(2 * 1024 * 1024)]), { kind: 'sfx' }), { code: 'audio_too_large' });
        assert.throws(() => checkAudioBody(MP3, { kind: 'voice' }), { code: 'bad_kind' });
        assert.equal(cleanAudioName('  Tavern\u0000 <b>night</b>  '), 'Tavern b night /b');
        assert.equal(cleanAudioName('x'.repeat(200)).length, 80);
    });

    it('resolves slots campaign first, then account, and drops missing Library sounds', () => {
        assert.equal(isAssignmentsPatch({ music: { hall: { type: 'library', id: 'aud-aaaaaaaaaaaa' } } }), true);
        assert.equal(isAssignmentsPatch({ music: { lobby: { type: 'off' } } }), false, 'unknown mood');
        assert.equal(isAssignmentsPatch({ sfx: { 'dice-roll': { type: 'library', id: '../x' } } }), false);
        assert.equal(isAssignmentsPatch({ voice: {} }), false);
        assert.equal(normaliseSlot({ type: 'off', extra: 1 }), null);
        const account = { music: { hall: { type: 'library', id: 'aud-aaaaaaaaaaaa' }, battle: { type: 'off' } }, sfx: {} };
        const campaign = { music: { hall: { type: 'library', id: 'aud-bbbbbbbbbbbb' } }, sfx: { 'dice-roll': { type: 'library', id: 'aud-cccccccccccc' } } };
        const all = resolveAssignments(account, campaign, () => true);
        assert.equal(all.music.hall.id, 'aud-bbbbbbbbbbbb');
        assert.equal(all.music.hall.scope, 'campaign');
        assert.equal(all.music.battle.scope, 'account');
        const missing = resolveAssignments(account, campaign, id => id === 'aud-aaaaaaaaaaaa');
        assert.equal(missing.music.hall.id, 'aud-aaaaaaaaaaaa', 'a deleted campaign sound falls back to the account choice');
        assert.equal(missing.sfx['dice-roll'], undefined, 'a deleted effect falls back to the default');
    });
});

describe('Boxes & Kitties audio Library routes', () => {
    let baseRoot;
    let server;
    let url;

    before(async () => {
        baseRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-audio-library-'));
        ({ server, url } = await startServer(baseRoot));
    });

    after(async () => {
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
        await testing.idle();
        testing.restart();
        fs.rmSync(baseRoot, { recursive: true, force: true });
    });

    it('uploads each supported format, lists it without hashes and stores it under the account', async () => {
        const mp3 = await upload(url, 'music', 'Tavern night', MP3, 'audio/mpeg');
        assert.equal(mp3.status, 201, JSON.stringify(mp3.data));
        assert.match(mp3.data.item.id, /^aud-[a-z2-7]{12}$/);
        assert.equal(mp3.data.item.mime, 'audio/mpeg');
        assert.equal(mp3.data.item.url, `/api/boxes-and-kitties/audio/library/${mp3.data.item.id}`);
        assert.equal(mp3.data.item.sha256, undefined);
        for (const [bytes, type, mime] of [[WAV, 'audio/x-wav', 'audio/wav'], [OGG, 'audio/ogg', 'audio/ogg'], [M4A, 'application/octet-stream', 'audio/mp4']]) {
            const result = await upload(url, 'sfx', 'Clink', bytes, type);
            assert.equal(result.status, 201, JSON.stringify(result.data));
            assert.equal(result.data.item.mime, mime);
        }
        const list = await call(url, 'GET', '/audio/library');
        assert.equal(list.status, 200);
        assert.equal(list.data.items.length, 4);
        assert.equal(list.data.usage.files, 4);
        assert.equal(list.data.usage.maxFiles, 400);
        const stored = path.join(baseRoot, 'alice', 'boxes-and-kitties', 'audio-library', 'objects', `${mp3.data.item.id}.mp3`);
        assert.deepEqual(fs.readFileSync(stored), MP3);
        const index = JSON.parse(fs.readFileSync(path.join(baseRoot, 'alice', 'boxes-and-kitties', 'audio-library', 'index.json'), 'utf8'));
        assert.equal(index.schema, 'bk-audio-library/1');
        assert.match(index.items[mp3.data.item.id].sha256, /^[a-f0-9]{64}$/);
    });

    it('refuses empty, mismatched, unknown, oversized and badly named uploads', async () => {
        const cases = [
            [await upload(url, 'sfx', 'x', Buffer.alloc(0), 'audio/mpeg'), 400, 'empty_audio'],
            [await upload(url, 'sfx', 'x', WAV, 'audio/mpeg'), 415, 'mime_mismatch'],
            [await upload(url, 'sfx', 'x', PNG, 'application/octet-stream'), 415, 'not_audio'],
            [await upload(url, 'sfx', 'x', MP3, 'audio/flac'), 415, 'bad_audio_type'],
            [await upload(url, 'sfx', 'x', Buffer.concat([MP3, Buffer.alloc(2 * 1024 * 1024)]), 'audio/mpeg'), 413, 'audio_too_large'],
            [await upload(url, 'voice', 'x', MP3, 'audio/mpeg'), 400, 'bad_kind'],
        ];
        for (const [result, status, code] of cases) {
            assert.equal(result.status, status, code);
            assert.equal(result.data.error, code);
        }
        const extra = await call(url, 'PUT', '/audio/library?kind=sfx&name=x&path=../../etc', MP3, { headers: { 'content-type': 'audio/mpeg' } });
        assert.equal(extra.status, 400);
        assert.equal(extra.data.error, 'unknown_field');
        const list = await call(url, 'GET', '/audio/library');
        assert.equal(list.data.items.length, 4, 'nothing refused was stored');
    });

    // ~/.local/share and other folders with a dot in front are ordinary places to keep the app or its data.
    it('serves a sound kept below a folder whose name starts with a dot', async () => {
        const created = await upload(url, 'sfx', 'Dotted', MP3, 'audio/mpeg', '.dotted');
        assert.ok([200, 201].includes(created.status), JSON.stringify(created.data));
        const sound = await call(url, 'GET', `/audio/library/${created.data.item.id}`, undefined, { account: '.dotted' });
        assert.equal(sound.status, 200);
        assert.deepEqual(sound.data, MP3);
    });

    it('serves a sound with byte ranges and locked-down headers', async () => {
        const created = await upload(url, 'music', 'Range test', MP3, 'audio/mpeg');
        const id = created.data.item.id;
        const full = await call(url, 'GET', `/audio/library/${id}`);
        assert.equal(full.status, 200);
        assert.deepEqual(full.data, MP3);
        assert.equal(full.headers.get('content-type'), 'audio/mpeg');
        assert.equal(full.headers.get('x-content-type-options'), 'nosniff');
        assert.equal(full.headers.get('accept-ranges'), 'bytes');
        assert.equal(full.headers.get('cache-control'), 'private, max-age=3600');
        assert.equal(full.headers.get('content-security-policy'), 'default-src \'none\'; media-src \'self\'; sandbox');
        const part = await call(url, 'GET', `/audio/library/${id}`, undefined, { headers: { range: 'bytes=0-9' } });
        assert.equal(part.status, 206);
        assert.equal(part.headers.get('content-range'), `bytes 0-9/${MP3.length}`);
        assert.deepEqual(part.data, MP3.subarray(0, 10));
        const tail = await call(url, 'GET', `/audio/library/${id}`, undefined, { headers: { range: 'bytes=-4' } });
        assert.equal(tail.status, 206);
        assert.deepEqual(tail.data, MP3.subarray(MP3.length - 4));
    });

    it('keeps accounts apart and refuses unsafe ids', async () => {
        const created = await upload(url, 'sfx', 'Mine', MP3, 'audio/mpeg');
        const id = created.data.item.id;
        const other = await call(url, 'GET', `/audio/library/${id}`, undefined, { account: 'bob' });
        assert.equal(other.status, 404);
        for (const bad of ['..%2F..%2Findex.json', 'aud-AAAAAAAAAAAA', 'aud-aaaaaaaaaaaa.mp3', 'index.json']) {
            const result = await call(url, 'GET', `/audio/library/${bad}`);
            assert.equal(result.status, 404, bad);
        }
        const removedByOther = await call(url, 'DELETE', `/audio/library/${id}`, undefined, { account: 'bob' });
        assert.equal(removedByOther.status, 404);
    });

    it('renames and deletes a sound', async () => {
        const created = await upload(url, 'sfx', 'Old name', MP3, 'audio/mpeg');
        const id = created.data.item.id;
        const renamed = await call(url, 'PATCH', `/audio/library/${id}`, { name: '  New name  ' });
        assert.equal(renamed.status, 200, JSON.stringify(renamed.data));
        assert.equal(renamed.data.item.name, 'New name');
        const badRename = await call(url, 'PATCH', `/audio/library/${id}`, { name: 'x', kind: 'music' });
        assert.equal(badRename.status, 400);
        const removed = await call(url, 'DELETE', `/audio/library/${id}`);
        assert.equal(removed.status, 200);
        assert.equal(removed.data.items.some(item => item.id === id), false);
        assert.equal((await call(url, 'GET', `/audio/library/${id}`)).status, 404);
        assert.equal(fs.existsSync(path.join(baseRoot, 'alice', 'boxes-and-kitties', 'audio-library', 'objects', `${id}.mp3`)), false);
    });

    it('enforces the per-account file and size quotas', async () => {
        const quotaRoot = path.join(baseRoot, 'quota', 'boxes-and-kitties', 'audio-library');
        fs.mkdirSync(quotaRoot, { recursive: true });
        const items = {};
        const letters = 'abcdefghijklmnopqrstuvwxyz234567';
        for (let index = 0; index < 400; index++) {
            const id = `aud-aaaaaaaaaa${letters[Math.floor(index / 32)]}${letters[index % 32]}`;
            items[id] = { kind: 'sfx', name: 'x', ext: 'mp3', bytes: 10, source: 'upload', added: '2026-12-01T00:00:00.000Z' };
        }
        assert.equal(Object.keys(items).length, 400);
        fs.writeFileSync(path.join(quotaRoot, 'index.json'), JSON.stringify({ schema: 'bk-audio-library/1', items }));
        const full = await upload(url, 'sfx', 'One more', MP3, 'audio/mpeg', 'quota');
        assert.equal(full.status, 413);
        assert.equal(full.data.error, 'audio_quota_files');

        const sizeRoot = path.join(baseRoot, 'size', 'boxes-and-kitties', 'audio-library');
        fs.mkdirSync(sizeRoot, { recursive: true });
        fs.writeFileSync(path.join(sizeRoot, 'index.json'), JSON.stringify({
            schema: 'bk-audio-library/1',
            items: { 'aud-aaaaaaaaaaaa': { kind: 'music', name: 'Big', ext: 'mp3', bytes: 500 * 1024 * 1024 - 100, source: 'upload', added: '2026-12-01T00:00:00.000Z' } },
        }));
        const tooBig = await upload(url, 'sfx', 'One more', MP3, 'audio/mpeg', 'size');
        assert.equal(tooBig.status, 413);
        assert.equal(tooBig.data.error, 'audio_quota_bytes');
    });

    it('assigns account and campaign slots, guards revisions and falls back when a sound is deleted', async () => {
        const music = (await upload(url, 'music', 'Hall theme', MP3, 'audio/mpeg')).data.item;
        const campaignMusic = (await upload(url, 'music', 'Campaign hall', MP3, 'audio/mpeg')).data.item;
        const dice = (await upload(url, 'sfx', 'Dice', MP3, 'audio/mpeg')).data.item;

        const empty = await call(url, 'GET', '/audio/assignments');
        assert.equal(empty.status, 200);
        assert.deepEqual(empty.data.account, { revision: 0, music: {}, sfx: {} });

        const wrongKind = await call(url, 'PUT', '/audio/assignments', { revision: 0, music: { hall: { type: 'library', id: dice.id } } });
        assert.equal(wrongKind.status, 400);
        assert.equal(wrongKind.data.error, 'wrong_kind');
        const missing = await call(url, 'PUT', '/audio/assignments', { revision: 0, music: { hall: { type: 'library', id: 'aud-zzzzzzzzzzzz' } } });
        assert.equal(missing.status, 404);
        const badSlot = await call(url, 'PUT', '/audio/assignments', { revision: 0, music: { hall: { type: 'spotify', uri: 'x' } } });
        assert.equal(badSlot.status, 400);

        const saved = await call(url, 'PUT', '/audio/assignments', { revision: 0, music: { hall: { type: 'library', id: music.id }, battle: { type: 'off' } } });
        assert.equal(saved.status, 200, JSON.stringify(saved.data));
        assert.equal(saved.data.account.revision, 1);
        assert.equal(saved.data.resolved.music.hall.url, `/api/boxes-and-kitties/audio/library/${music.id}`);
        const stale = await call(url, 'PUT', '/audio/assignments', { revision: 0, music: { hall: { type: 'off' } } });
        assert.equal(stale.status, 409);
        assert.equal(stale.data.error, 'audio_conflict');

        const campaignId = await createCampaign(url);
        const campaignView = await call(url, 'GET', `/campaigns/${campaignId}/audio`);
        assert.equal(campaignView.status, 200, JSON.stringify(campaignView.data));
        assert.equal(campaignView.data.campaign.revision, 0);
        const override = await call(url, 'PUT', `/campaigns/${campaignId}/audio`, {
            revision: 0,
            music: { hall: { type: 'library', id: campaignMusic.id } },
            sfx: { 'dice-roll': { type: 'library', id: dice.id } },
        });
        assert.equal(override.status, 200, JSON.stringify(override.data));
        assert.equal(override.data.campaign.revision, 1);
        const familyAudio = path.join(baseRoot, 'alice', 'boxes-and-kitties', 'appearance', override.data.campaign.familyId, 'audio.json');
        const onDisk = JSON.parse(fs.readFileSync(familyAudio, 'utf8'));
        assert.equal(JSON.stringify(onDisk).includes('ID3'), false, 'the campaign file holds references, never audio');
        assert.equal(onDisk.audio.music.hall.id, campaignMusic.id);

        const resolved = await call(url, 'GET', `/audio/assignments?campaign=${campaignId}`);
        assert.equal(resolved.data.resolved.music.hall.id, campaignMusic.id);
        assert.equal(resolved.data.resolved.music.hall.scope, 'campaign');
        assert.equal(resolved.data.resolved.music.battle.type, 'off');
        assert.equal(resolved.data.resolved.sfx['dice-roll'].scope, 'campaign');

        const staleCampaign = await call(url, 'PUT', `/campaigns/${campaignId}/audio`, { revision: 0, music: { hall: { type: 'off' } } });
        assert.equal(staleCampaign.status, 409);

        await call(url, 'DELETE', `/audio/library/${campaignMusic.id}`);
        await call(url, 'DELETE', `/audio/library/${dice.id}`);
        const fallback = await call(url, 'GET', `/audio/assignments?campaign=${campaignId}`);
        assert.equal(fallback.status, 200);
        assert.equal(fallback.data.resolved.music.hall.id, music.id, 'the deleted campaign sound falls back to the account choice');
        assert.equal(fallback.data.resolved.music.hall.scope, 'account');
        assert.equal(fallback.data.resolved.sfx['dice-roll'], undefined, 'the deleted effect falls back to the default');

        await call(url, 'DELETE', `/audio/library/${music.id}`);
        const allDefault = await call(url, 'GET', `/audio/assignments?campaign=${campaignId}`);
        assert.equal(allDefault.data.resolved.music.hall, undefined);

        const reset = await call(url, 'PUT', `/campaigns/${campaignId}/audio`, { revision: 1, resetAll: true });
        assert.equal(reset.status, 200, JSON.stringify(reset.data));
        assert.deepEqual(reset.data.campaign.music, {});
        assert.deepEqual(reset.data.campaign.sfx, {});

        const otherAccount = await call(url, 'GET', `/campaigns/${campaignId}/audio`, undefined, { account: 'bob' });
        assert.equal(otherAccount.status, 404);
    });
});
