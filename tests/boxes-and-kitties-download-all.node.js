import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';

import { CHAPTER_MAP } from '../src/boxes-and-kitties/art/manifest.js';
import { artTesting, isChapterInstalled } from '../src/boxes-and-kitties/art/packs.js';
import { AUDIO_CHAPTER_MAP } from '../src/boxes-and-kitties/audio/manifest.js';
import { audioTesting, isAudioChapterInstalled } from '../src/boxes-and-kitties/audio/packs.js';
import {
    cancelDownloadAll,
    downloadAllTesting,
    downloadDir,
    getDownloadAll,
    JOB_FILE,
    pauseDownloadAll,
    resumeDownloadAll,
    retryFailedDownloads,
    startDownloadAll,
} from '../src/boxes-and-kitties/assets/download-all.js';
import { optionalAssetsCatalogue, optionalTesting } from '../src/boxes-and-kitties/assets/optional.js';
import { router as bkRouter } from '../src/endpoints/boxes-and-kitties.js';
import {
    audioChapterFiles,
    buildPackFixture,
    firstTrackIndex,
    httpRequest,
    makeWebpBytes,
    startApiServer,
    startPackServer,
} from './boxes-and-kitties-pack-fixtures.js';

const ART_PACK = 'genre-wuxia';
const SFX_PACK = 'audio-sfx-extended';
const FANTASY_PACK = 'audio-music-fantasy';
const HORROR_PACK = 'audio-music-horror';
const BIG_FILE_BYTES = 48 * 1024;

function audioFiles(chapterId, seedBase, size = 64) {
    return audioChapterFiles(AUDIO_CHAPTER_MAP.get(chapterId), seedBase, index => size + index);
}

function artFiles(chapterId) {
    return CHAPTER_MAP.get(chapterId).files.map((entry, index) => ({
        file: entry.file,
        id: entry.id,
        data: makeWebpBytes(100 + index),
    }));
}

function wait(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

async function waitFor(predicate, label, timeoutMs = 8000) {
    const started = Date.now();
    for (;;) {
        const value = await predicate();
        if (value) return value;
        if (Date.now() - started > timeoutMs) throw new Error(`Timed out waiting for ${label}`);
        await wait(15);
    }
}

describe('Boxes & Kitties Download all optional assets', () => {
    let dataRoot;
    let userRoot;
    let packServer;
    let api;
    let previousDataRoot;
    const artFixture = buildPackFixture(CHAPTER_MAP.get(ART_PACK), artFiles(ART_PACK));
    const sfxFixture = buildPackFixture(AUDIO_CHAPTER_MAP.get(SFX_PACK), audioFiles(SFX_PACK, 1));
    const fantasyFixture = buildPackFixture(AUDIO_CHAPTER_MAP.get(FANTASY_PACK), audioFiles(FANTASY_PACK, 20, BIG_FILE_BYTES));
    const horrorFixture = buildPackFixture(AUDIO_CHAPTER_MAP.get(HORROR_PACK), audioFiles(HORROR_PACK, 40));
    const tamperedHorror = buildPackFixture(AUDIO_CHAPTER_MAP.get(HORROR_PACK), audioFiles(HORROR_PACK, 40), { tamperSha: true });
    const packIds = [ART_PACK, SFX_PACK, FANTASY_PACK, HORROR_PACK];

    function resetInstalled() {
        fs.rmSync(path.join(dataRoot, '_cache'), { recursive: true, force: true });
    }

    before(async () => {
        dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-download-all-'));
        userRoot = path.join(dataRoot, 'default-user');
        fs.mkdirSync(userRoot, { recursive: true });
        previousDataRoot = global.DATA_ROOT;
        global.DATA_ROOT = dataRoot;
        packServer = await startPackServer(new Map([
            [`/${artFixture.spec.archive}`, artFixture.zip],
            [`/${sfxFixture.spec.archive}`, sfxFixture.zip],
            [`/${fantasyFixture.spec.archive}`, fantasyFixture.zip],
            [`/${horrorFixture.spec.archive}`, horrorFixture.zip],
        ]));
        artTesting.setDownloadOverride({ baseUrl: packServer.baseUrl, allowLocalhost: true });
        artTesting.setChapterOverrides({ [ART_PACK]: artFixture.spec });
        audioTesting.setDownloadOverride({ baseUrl: packServer.baseUrl, allowLocalhost: true });
        audioTesting.setChapterOverrides({
            [SFX_PACK]: sfxFixture.spec,
            [FANTASY_PACK]: fantasyFixture.spec,
            [HORROR_PACK]: horrorFixture.spec,
        });
        api = await startApiServer(bkRouter, userRoot);
    });

    afterEach(async () => {
        await downloadAllTesting.reset();
        optionalTesting.reset();
        for (const id of packIds) packServer.behave(`/${CHAPTER_MAP.get(id)?.archive ?? AUDIO_CHAPTER_MAP.get(id).archive}`, null);
        packServer.routes.set(`/${horrorFixture.spec.archive}`, horrorFixture.zip);
        audioTesting.setChapterOverrides({
            [SFX_PACK]: sfxFixture.spec,
            [FANTASY_PACK]: fantasyFixture.spec,
            [HORROR_PACK]: horrorFixture.spec,
        });
        resetInstalled();
        packServer.requests.length = 0;
    });

    after(async () => {
        await downloadAllTesting.reset();
        artTesting.reset();
        audioTesting.reset();
        optionalTesting.reset();
        global.DATA_ROOT = previousDataRoot;
        await api.close();
        await packServer.close();
        fs.rmSync(dataRoot, { recursive: true, force: true });
    });

    it('lists art and audio packs together with remaining size and a disk check', async () => {
        optionalTesting.setStatfs(() => 10 * 1024 * 1024 * 1024);
        audioTesting.setChapterOverrides({
            [SFX_PACK]: sfxFixture.spec,
            [FANTASY_PACK]: fantasyFixture.spec,
            [HORROR_PACK]: horrorFixture.spec,
            'audio-music-future': { bytes: null, sha256: null },
        });
        const catalogue = await optionalAssetsCatalogue({ dataRoot });
        assert.match(catalogue.catalogueVersion, /^art-1\.0\.0\.33\+audio-1\.0\.0$/);
        assert.equal(catalogue.artVersion, '1.0.0');
        assert.equal(catalogue.audioVersion, '1.0.0');
        const byId = new Map(catalogue.packs.map(pack => [pack.id, pack]));
        assert.equal(byId.get(ART_PACK).type, 'art');
        assert.equal(byId.get(SFX_PACK).type, 'audio');
        assert.equal(byId.get(SFX_PACK).available, true);
        assert.equal(byId.get('audio-music-future').available, false, 'unpublished chapters are listed but not downloadable');
        assert.deepEqual(catalogue.groups.map(group => group.id), ['table', 'genres', 'stories', 'music', 'sfx']);
        assert.equal(catalogue.totals.remainingBytes, catalogue.packs
            .filter(pack => pack.available && !pack.installed)
            .reduce((sum, pack) => sum + pack.bytes, 0));
        assert.equal(catalogue.disk.neededBytes, Math.ceil(catalogue.totals.remainingBytes * 1.5));
        assert.equal(catalogue.disk.enough, true);
    });

    it('downloads every requested pack in turn, skips installed ones and reports installed state', async () => {
        const started = await startDownloadAll({ dataRoot, packs: packIds });
        assert.equal(started.state, 'running');
        assert.equal(started.packsTotal, 4);
        assert.equal(started.items[0].type, 'art', 'art packs come first');
        await downloadAllTesting.waitForIdle(dataRoot);
        const done = await getDownloadAll({ dataRoot });
        assert.equal(done.state, 'done');
        assert.equal(done.packsDone, 4);
        assert.equal(done.bytesDone, done.bytesTotal);
        assert.ok(done.items.every(item => item.state === 'installed'));
        assert.equal(isChapterInstalled(ART_PACK, dataRoot), true);
        for (const id of [SFX_PACK, FANTASY_PACK, HORROR_PACK]) assert.equal(isAudioChapterInstalled(id, dataRoot), true);
        const requested = packServer.requests.map(request => request.path);
        assert.deepEqual(requested, [artFixture.spec.archive, sfxFixture.spec.archive, fantasyFixture.spec.archive, horrorFixture.spec.archive].map(name => `/${name}`), 'one request per pack, in order');
        assert.ok(packServer.requests.every(request => /^Neconyan-BoxesAndKitties\//.test(request.userAgent)));
        const stored = JSON.parse(fs.readFileSync(path.join(downloadDir(dataRoot), JOB_FILE), 'utf8'));
        assert.equal(stored.schema, 'bk.download-all/1');
        assert.equal(stored.state, 'done');
        assert.deepEqual(fs.readdirSync(downloadDir(dataRoot)).filter(name => name !== JOB_FILE), [], 'no part files are left behind');

        packServer.requests.length = 0;
        const again = await startDownloadAll({ dataRoot, packs: packIds });
        assert.equal(again.state, 'done', 'nothing left to fetch');
        assert.equal(again.packsTotal, 0);
        assert.equal(packServer.requests.length, 0);
    });

    it('pauses mid-pack, keeps the part file and resumes with an HTTP Range request', async () => {
        const fantasyPath = `/${fantasyFixture.spec.archive}`;
        packServer.behave(fantasyPath, { slowChunk: 4096, slowDelayMs: 25 });
        await startDownloadAll({ dataRoot, packs: [FANTASY_PACK] });
        await waitFor(async () => {
            const job = await getDownloadAll({ dataRoot });
            return job.current?.bytesDone >= 16 * 1024;
        }, 'partial progress');
        const paused = await pauseDownloadAll({ dataRoot });
        assert.equal(paused.state, 'paused');
        assert.equal(paused.current, null);
        assert.equal(paused.items[0].state, 'waiting');
        const partPath = path.join(downloadDir(dataRoot), `audio-${FANTASY_PACK}.part`);
        const kept = fs.statSync(partPath).size;
        assert.ok(kept > 0 && kept < fantasyFixture.spec.bytes, 'the partial file stays on disk');
        assert.ok(paused.bytesDone >= kept, 'paused progress counts the part file');
        assert.deepEqual(await pauseDownloadAll({ dataRoot }), paused, 'pausing twice is harmless');
        await assert.rejects(startDownloadAll({ dataRoot }), error => error.status === 409 && error.code === 'job_running' && error.job.state === 'paused');

        packServer.behave(fantasyPath, null);
        const resumed = await resumeDownloadAll({ dataRoot });
        assert.equal(resumed.state, 'running');
        await downloadAllTesting.waitForIdle(dataRoot);
        const done = await getDownloadAll({ dataRoot });
        assert.equal(done.state, 'done');
        assert.equal(done.items[0].state, 'installed');
        assert.equal(isAudioChapterInstalled(FANTASY_PACK, dataRoot), true);
        const ranged = packServer.requests.filter(request => request.path === fantasyPath);
        assert.equal(ranged.length, 2);
        assert.equal(ranged[0].range, null);
        assert.match(ranged[1].range, /^bytes=\d+-$/);
        assert.ok(Number(ranged[1].range.slice(6, -1)) >= kept, 'the resume starts after the kept bytes');
        assert.equal(fs.existsSync(partPath), false);
    });

    it('restarts a pack from scratch when the server ignores the Range header', async () => {
        const fantasyPath = `/${fantasyFixture.spec.archive}`;
        packServer.behave(fantasyPath, { slowChunk: 4096, slowDelayMs: 25 });
        await startDownloadAll({ dataRoot, packs: [FANTASY_PACK] });
        await waitFor(async () => (await getDownloadAll({ dataRoot })).current?.bytesDone >= 8 * 1024, 'partial progress');
        await pauseDownloadAll({ dataRoot });
        packServer.behave(fantasyPath, { ignoreRange: true });
        await resumeDownloadAll({ dataRoot });
        await downloadAllTesting.waitForIdle(dataRoot);
        assert.equal((await getDownloadAll({ dataRoot })).state, 'done');
        assert.equal(isAudioChapterInstalled(FANTASY_PACK, dataRoot), true, 'a full 200 reply replaces the part instead of appending');
    });

    it('comes back paused after a server restart and can resume', async () => {
        const fantasyPath = `/${fantasyFixture.spec.archive}`;
        packServer.behave(fantasyPath, { slowChunk: 4096, slowDelayMs: 25 });
        await startDownloadAll({ dataRoot, packs: [SFX_PACK, FANTASY_PACK] });
        await waitFor(async () => (await getDownloadAll({ dataRoot })).current?.id === FANTASY_PACK, 'second pack');
        await downloadAllTesting.forget(dataRoot);
        const reloaded = await getDownloadAll({ dataRoot });
        assert.equal(reloaded.state, 'paused', 'a running job is reloaded as paused');
        assert.equal(reloaded.current, null);
        assert.deepEqual(reloaded.items.map(item => item.state), ['installed', 'waiting']);
        packServer.behave(fantasyPath, null);
        await resumeDownloadAll({ dataRoot });
        await downloadAllTesting.waitForIdle(dataRoot);
        assert.equal((await getDownloadAll({ dataRoot })).state, 'done');
    });

    it('cancels, deletes the part file and keeps packs already installed', async () => {
        const fantasyPath = `/${fantasyFixture.spec.archive}`;
        packServer.behave(fantasyPath, { slowChunk: 4096, slowDelayMs: 25 });
        await startDownloadAll({ dataRoot, packs: [SFX_PACK, FANTASY_PACK, HORROR_PACK] });
        await waitFor(async () => (await getDownloadAll({ dataRoot })).current?.bytesDone >= 8 * 1024, 'partial progress');
        const cancelled = await cancelDownloadAll({ dataRoot });
        assert.equal(cancelled.state, 'cancelled');
        assert.deepEqual(cancelled.items.map(item => item.state), ['installed', 'cancelled', 'cancelled']);
        assert.equal(isAudioChapterInstalled(SFX_PACK, dataRoot), true, 'installed packs are kept');
        assert.equal(isAudioChapterInstalled(FANTASY_PACK, dataRoot), false);
        assert.equal(fs.existsSync(path.join(downloadDir(dataRoot), `audio-${FANTASY_PACK}.part`)), false);
        await assert.rejects(pauseDownloadAll({ dataRoot }), error => error.status === 409 && error.code === 'job_not_running');
        await assert.rejects(retryFailedDownloads({ dataRoot }), error => error.code === 'nothing_to_retry');
        const fresh = await startDownloadAll({ dataRoot, packs: [SFX_PACK, FANTASY_PACK] });
        assert.deepEqual(fresh.items.map(item => item.id), [FANTASY_PACK], 'a new job skips the installed pack');
    });

    it('records network and checksum failures, continues with the next pack and retries only failed ones', async () => {
        const horrorPath = `/${horrorFixture.spec.archive}`;
        const sfxPath = `/${sfxFixture.spec.archive}`;
        packServer.behave(sfxPath, { status: 503 });
        audioTesting.setChapterOverrides({
            [SFX_PACK]: sfxFixture.spec,
            [FANTASY_PACK]: fantasyFixture.spec,
            [HORROR_PACK]: tamperedHorror.spec,
        });
        await startDownloadAll({ dataRoot, packs: [SFX_PACK, FANTASY_PACK, HORROR_PACK] });
        await downloadAllTesting.waitForIdle(dataRoot);
        const failed = await getDownloadAll({ dataRoot });
        assert.equal(failed.state, 'failed');
        assert.equal(failed.packsDone, 1);
        assert.equal(failed.packsFailed, 2);
        const byId = new Map(failed.items.map(item => [item.id, item]));
        assert.equal(byId.get(SFX_PACK).state, 'failed');
        assert.equal(byId.get(SFX_PACK).error.reason, 'network');
        assert.equal(byId.get(FANTASY_PACK).state, 'installed', 'a failure does not stop the next pack');
        assert.equal(byId.get(HORROR_PACK).state, 'failed');
        assert.equal(byId.get(HORROR_PACK).error.reason, 'checksum');
        assert.equal(byId.get(HORROR_PACK).error.code, 'audio_checksum_mismatch');
        assert.equal(fs.existsSync(path.join(downloadDir(dataRoot), `audio-${HORROR_PACK}.part`)), false, 'a bad file is deleted');

        packServer.behave(sfxPath, null);
        audioTesting.setChapterOverrides({
            [SFX_PACK]: sfxFixture.spec,
            [FANTASY_PACK]: fantasyFixture.spec,
            [HORROR_PACK]: horrorFixture.spec,
        });
        packServer.requests.length = 0;
        const retried = await retryFailedDownloads({ dataRoot });
        assert.equal(retried.state, 'running');
        await downloadAllTesting.waitForIdle(dataRoot);
        const done = await getDownloadAll({ dataRoot });
        assert.equal(done.state, 'done');
        assert.ok(done.items.every(item => item.state === 'installed'));
        assert.deepEqual(packServer.requests.map(request => request.path).sort(), [sfxPath, horrorPath].sort(), 'only failed packs are fetched again');
    });

    it('rejects an archive with a path escaping its folder', async () => {
        const track = firstTrackIndex(AUDIO_CHAPTER_MAP.get(HORROR_PACK));
        const evil = buildPackFixture(AUDIO_CHAPTER_MAP.get(HORROR_PACK), audioFiles(HORROR_PACK, 40).map((entry, index) => (
            index === track ? { ...entry, name: `../${entry.file}` } : entry
        )));
        packServer.routes.set(`/${horrorFixture.spec.archive}`, evil.zip);
        audioTesting.setChapterOverrides({ [HORROR_PACK]: evil.spec });
        await startDownloadAll({ dataRoot, packs: [HORROR_PACK] });
        await downloadAllTesting.waitForIdle(dataRoot);
        const job = await getDownloadAll({ dataRoot });
        assert.equal(job.items[0].state, 'failed');
        assert.equal(job.items[0].error.code, 'audio_archive_unsafe');
        assert.equal(isAudioChapterInstalled(HORROR_PACK, dataRoot), false);
        const cacheRoot = path.join(dataRoot, '_cache', 'boxes-and-kitties');
        assert.equal(fs.existsSync(path.join(cacheRoot, 'audio-packs', '1.0.0', AUDIO_CHAPTER_MAP.get(HORROR_PACK).files[track].file)), false);
    });

    it('refuses to start when the disk lacks 1.5 times the remaining size', async () => {
        const remaining = sfxFixture.spec.bytes;
        optionalTesting.setStatfs(() => Math.floor(remaining * 1.4));
        await assert.rejects(startDownloadAll({ dataRoot, packs: [SFX_PACK] }), error => (
            error.status === 507 && error.code === 'not_enough_space' && error.disk.enough === false
            && error.disk.neededBytes === Math.ceil(remaining * 1.5)
        ));
        assert.equal(await getDownloadAll({ dataRoot }), null, 'no job was created');
        optionalTesting.setStatfs(() => Math.ceil(remaining * 1.5));
        const started = await startDownloadAll({ dataRoot, packs: [SFX_PACK] });
        assert.equal(started.disk.enough, true);
        await downloadAllTesting.waitForIdle(dataRoot);
    });

    it('drives the job through the HTTP routes', async () => {
        optionalTesting.setStatfs(() => 64);
        const refused = await httpRequest(api.baseUrl, 'POST', '/api/boxes-and-kitties/assets/download-all', { packs: [SFX_PACK] });
        assert.equal(refused.status, 507);
        assert.equal(refused.body.error, 'not_enough_space');
        assert.equal(refused.body.disk.enough, false);
        assert.match(refused.body.message, /not enough free space/);
        optionalTesting.reset();

        const badBody = await httpRequest(api.baseUrl, 'POST', '/api/boxes-and-kitties/assets/download-all', { packs: ['../etc'] });
        assert.equal(badBody.status, 400);

        const catalogue = await httpRequest(api.baseUrl, 'GET', '/api/boxes-and-kitties/assets/optional');
        assert.equal(catalogue.status, 200);
        assert.equal(catalogue.body.job, null);

        const fantasyPath = `/${fantasyFixture.spec.archive}`;
        packServer.behave(fantasyPath, { slowChunk: 4096, slowDelayMs: 25 });
        const started = await httpRequest(api.baseUrl, 'POST', '/api/boxes-and-kitties/assets/download-all', { packs: [FANTASY_PACK] });
        assert.equal(started.status, 200);
        assert.equal(started.body.job.state, 'running');
        const busy = await httpRequest(api.baseUrl, 'POST', '/api/boxes-and-kitties/assets/download-all', {});
        assert.equal(busy.status, 409);
        assert.equal(busy.body.error, 'job_running');

        const paused = await httpRequest(api.baseUrl, 'POST', '/api/boxes-and-kitties/assets/download-all/pause', {});
        assert.equal(paused.body.job.state, 'paused');
        packServer.behave(fantasyPath, null);
        const resumed = await httpRequest(api.baseUrl, 'POST', '/api/boxes-and-kitties/assets/download-all/resume', {});
        assert.equal(resumed.body.job.state, 'running');
        await downloadAllTesting.waitForIdle(dataRoot);
        const status = await httpRequest(api.baseUrl, 'GET', '/api/boxes-and-kitties/assets/download-all');
        assert.equal(status.body.job.state, 'done');
        const after = await httpRequest(api.baseUrl, 'GET', '/api/boxes-and-kitties/assets/optional');
        assert.equal(after.body.packs.find(pack => pack.id === FANTASY_PACK).installed, true);
        assert.equal(after.body.job.state, 'done');

        const retry = await httpRequest(api.baseUrl, 'POST', '/api/boxes-and-kitties/assets/download-all/retry-failed', {});
        assert.equal(retry.status, 409);
        assert.equal(retry.body.error, 'nothing_to_retry');
        const dismissed = await httpRequest(api.baseUrl, 'POST', '/api/boxes-and-kitties/assets/download-all/dismiss', {});
        assert.equal(dismissed.status, 200);
        assert.equal(dismissed.body.job, null);
        const cancel = await httpRequest(api.baseUrl, 'POST', '/api/boxes-and-kitties/assets/download-all/cancel', {});
        assert.equal(cancel.status, 409);
    });

    it('serialises concurrent startDownloadAll calls without leaving done+active state (BK12)', async () => {
        const fantasyPath = `/${fantasyFixture.spec.archive}`;
        packServer.behave(fantasyPath, { slowChunk: 4096, slowDelayMs: 40 });
        const [first, second] = await Promise.all([
            httpRequest(api.baseUrl, 'POST', '/api/boxes-and-kitties/assets/download-all', { packs: [FANTASY_PACK] }),
            httpRequest(api.baseUrl, 'POST', '/api/boxes-and-kitties/assets/download-all', { packs: [FANTASY_PACK] }),
        ]);
        const statuses = [first.status, second.status].sort((a, b) => a - b);
        assert.deepEqual(statuses, [200, 409]);
        const rejected = first.status === 409 ? first : second;
        assert.equal(rejected.body.error, 'job_running');
        const snap = await httpRequest(api.baseUrl, 'GET', '/api/boxes-and-kitties/assets/download-all');
        assert.equal(snap.body.job.state, 'running');
        const cancel = await httpRequest(api.baseUrl, 'POST', '/api/boxes-and-kitties/assets/download-all/cancel', {});
        assert.equal(cancel.status, 200);
        await downloadAllTesting.waitForIdle(dataRoot);
    });
});
