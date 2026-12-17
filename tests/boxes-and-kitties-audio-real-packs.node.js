import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import { AUDIO_MANIFEST } from '../src/boxes-and-kitties/audio/manifest.js';
import { audioCatalogue, audioTesting, isAudioChapterInstalled, resolveCoreAudioFile } from '../src/boxes-and-kitties/audio/packs.js';
import { downloadAllTesting, getDownloadAll, startDownloadAll } from '../src/boxes-and-kitties/assets/download-all.js';
import { optionalTesting } from '../src/boxes-and-kitties/assets/optional.js';
import { router as bkRouter } from '../src/endpoints/boxes-and-kitties.js';
import { httpRequest, sha256, startApiServer, startPackServer } from './boxes-and-kitties-pack-fixtures.js';

// The published v1.2.0 archives are built outside the repository. Point this at their folder to
// check that the real packs unpack, verify and credit correctly; the suite skips when absent.
const PACKS_DIR = process.env.NECONYAN_BK_AUDIO_PACKS_DIR || '/tmp/opencode/bk-audio-v1.2.0/packs';
const havePacks = AUDIO_MANIFEST.chapters.every(chapter => fs.existsSync(path.join(PACKS_DIR, chapter.archive)));

describe('Boxes & Kitties real audio packs', { skip: havePacks ? false : `no archives in ${PACKS_DIR}` }, () => {
    let dataRoot;
    let userRoot;
    let packServer;
    let api;
    let previousDataRoot;

    before(async () => {
        dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-audio-real-'));
        userRoot = path.join(dataRoot, 'default-user');
        fs.mkdirSync(userRoot, { recursive: true });
        previousDataRoot = global.DATA_ROOT;
        global.DATA_ROOT = dataRoot;
        packServer = await startPackServer(new Map(AUDIO_MANIFEST.chapters.map(chapter => [
            `/${chapter.archive}`,
            fs.readFileSync(path.join(PACKS_DIR, chapter.archive)),
        ])));
        audioTesting.setDownloadOverride({ baseUrl: packServer.baseUrl, allowLocalhost: true });
        optionalTesting.setStatfs(() => 64 * 1024 * 1024 * 1024);
        api = await startApiServer(bkRouter, userRoot);
    });

    after(async () => {
        await downloadAllTesting.reset();
        audioTesting.reset();
        optionalTesting.reset();
        global.DATA_ROOT = previousDataRoot;
        await api?.close();
        await packServer?.close();
        fs.rmSync(dataRoot, { recursive: true, force: true });
    });

    it('ships every bundled sound in the repository with its published size and hash', () => {
        for (const entry of AUDIO_MANIFEST.core) {
            const file = resolveCoreAudioFile(entry.kind, entry.file);
            assert.ok(file, entry.file);
            const bytes = fs.readFileSync(file);
            assert.equal(bytes.length, entry.bytes, entry.file);
            assert.equal(sha256(bytes), entry.sha256, entry.file);
        }
    });

    it('installs all seven published archives through Download all and credits every track', async () => {
        const ids = AUDIO_MANIFEST.chapters.map(chapter => chapter.id);
        const started = await startDownloadAll({ dataRoot, packs: ids });
        assert.equal(started.packsTotal, ids.length);
        await downloadAllTesting.waitForIdle(dataRoot);
        const job = await getDownloadAll({ dataRoot });
        assert.equal(job.state, 'done', JSON.stringify(job.items.filter(item => item.state !== 'installed')));
        for (const id of ids) assert.equal(isAudioChapterInstalled(id, dataRoot), true, id);

        const catalogue = audioCatalogue({ dataRoot });
        assert.equal(catalogue.tracks.length, AUDIO_MANIFEST.assets.length);

        const credits = await httpRequest(api.baseUrl, 'GET', '/api/boxes-and-kitties/audio/credits');
        assert.equal(credits.status, 200);
        assert.equal(credits.body.tracks.length, AUDIO_MANIFEST.assets.length);
        const byLicence = Object.fromEntries(credits.body.licences.map(entry => [entry.id, entry.count]));
        const expected = AUDIO_MANIFEST.assets.reduce((counts, asset) => {
            counts[asset.licence] = (counts[asset.licence] ?? 0) + 1;
            return counts;
        }, {});
        assert.deepEqual(byLicence, expected);
        assert.ok(expected['CC-BY-4.0'] > 0);
        for (const credit of credits.body.tracks) {
            assert.ok(credit.title && credit.author && credit.licenceTitle && credit.chapterTitle, credit.id);
            if (credit.licence === 'CC-BY-4.0') {
                assert.equal(credit.attributionRequired, true, credit.id);
                assert.match(credit.sourceUrl, /^https:\/\//, credit.id);
                assert.equal(credit.licenceUrl, 'https://creativecommons.org/licenses/by/4.0/', credit.id);
            }
        }

        const sample = catalogue.tracks.find(track => track.chapter === 'audio-music-essentials');
        const served = await httpRequest(api.baseUrl, 'GET', sample.url, undefined, { Range: 'bytes=0-15' });
        assert.equal(served.status, 206);
        assert.equal(served.headers['content-type'], 'audio/mpeg');
    });
});
