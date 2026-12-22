import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import {
    AUDIO_CHAPTER_MAP,
    AUDIO_MANIFEST,
    AUDIO_MANIFEST_ACTUAL_SHA256,
    AUDIO_MANIFEST_SHA256,
    CORE_AUDIO_ASSETS,
    familyForGenre,
    isMp3Bytes,
    licenceInfo,
} from '../src/boxes-and-kitties/audio/manifest.js';
import {
    audioCatalogue,
    audioPacksRoot,
    audioTesting,
    downloadAudioChapter,
    isAudioChapterInstalled,
    listAudioPacks,
    removeAudioChapter,
    resolveCoreAudioFile,
} from '../src/boxes-and-kitties/audio/packs.js';
import { AUDIO_SETTINGS_DEFAULTS, isAudioSettingsPatch, normaliseAudioSettings } from '../src/boxes-and-kitties/audio/settings.js';
import { router as bkRouter } from '../src/endpoints/boxes-and-kitties.js';
import {
    audioChapterFiles,
    buildPackFixture,
    firstTrackIndex,
    httpRequest,
    makeMp3Bytes,
    startApiServer,
    startPackServer,
} from './boxes-and-kitties-pack-fixtures.js';

const SFX_CHAPTER = 'audio-sfx-extended';
const FANTASY_CHAPTER = 'audio-music-fantasy';

const ACT_BREAK = 'sfx-ext-act-break-v1';

function chapterFiles(chapterId, seedBase = 1) {
    return audioChapterFiles(AUDIO_CHAPTER_MAP.get(chapterId), seedBase);
}

describe('Boxes & Kitties audio packs and bundled sounds', () => {
    let dataRoot;
    let userRoot;
    let coreDir;
    let packServer;
    let api;
    let previousDataRoot;
    const sfxFixture = buildPackFixture(AUDIO_CHAPTER_MAP.get(SFX_CHAPTER), chapterFiles(SFX_CHAPTER));
    const fantasyFixture = buildPackFixture(AUDIO_CHAPTER_MAP.get(FANTASY_CHAPTER), chapterFiles(FANTASY_CHAPTER, 20));

    before(async () => {
        // A dot folder in the install path (~/.local/share/...) must not hide the sounds.
        dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), '.bk-audio-packs-'));
        userRoot = path.join(dataRoot, 'default-user');
        fs.mkdirSync(userRoot, { recursive: true });
        coreDir = path.join(dataRoot, 'core-fixture');
        fs.mkdirSync(path.join(coreDir, 'sfx'), { recursive: true });
        fs.mkdirSync(path.join(coreDir, 'music'), { recursive: true });
        previousDataRoot = global.DATA_ROOT;
        global.DATA_ROOT = dataRoot;
        packServer = await startPackServer(new Map([
            [`/${sfxFixture.spec.archive}`, sfxFixture.zip],
            [`/${fantasyFixture.spec.archive}`, fantasyFixture.zip],
        ]));
        audioTesting.setDownloadOverride({ baseUrl: packServer.baseUrl, allowLocalhost: true });
        audioTesting.setChapterOverrides({
            [SFX_CHAPTER]: {
                ...sfxFixture.spec,
                assets: {
                    [ACT_BREAK]: {
                        provenance: { author: 'Fixture Composer', source: 'Fixture Library', sourceUrl: 'https://example.org/act-break', licence: 'CC-BY-4.0' },
                    },
                },
            },
            [FANTASY_CHAPTER]: fantasyFixture.spec,
        });
        audioTesting.setCoreDir(coreDir);
        api = await startApiServer(bkRouter, userRoot);
    });

    after(async () => {
        audioTesting.reset();
        global.DATA_ROOT = previousDataRoot;
        await api.close();
        await packServer.close();
        fs.rmSync(dataRoot, { recursive: true, force: true });
    });

    it('pins a structured audio manifest with core sounds, seven chapters and per-track credits', () => {
        assert.equal(AUDIO_MANIFEST.schema, 'bk.audio-manifest/1');
        assert.equal(AUDIO_MANIFEST.audioVersion, '1.0.0');
        assert.equal(AUDIO_MANIFEST.releaseTag, 'audio-v1.0.0');
        assert.equal(AUDIO_MANIFEST_ACTUAL_SHA256, AUDIO_MANIFEST_SHA256);
        const music = CORE_AUDIO_ASSETS.filter(asset => asset.kind === 'music').map(asset => asset.file).sort();
        const sfx = CORE_AUDIO_ASSETS.filter(asset => asset.kind === 'sfx');
        assert.deepEqual(music, ['battle-v1.mp3', 'hall-v1.mp3', 'story-v1.mp3']);
        assert.equal(sfx.length, 29);
        assert.equal(new Set(sfx.map(asset => asset.cue)).size, 28);
        assert.ok(sfx.reduce((total, asset) => total + asset.bytes, 0) > 0);
        assert.equal(AUDIO_MANIFEST.chapters.length, 7);
        assert.equal(AUDIO_MANIFEST.coreMaxBytes, 2.5 * 1024 * 1024);
        for (const asset of AUDIO_MANIFEST.assets) {
            assert.ok(['CC0-1.0', 'CC-BY-4.0'].includes(asset.provenance.licence), asset.id);
            for (const key of ['author', 'source', 'sourceUrl', 'licence']) assert.ok(key in asset.provenance, `${asset.id} ${key}`);
            if (asset.chapter === 'core') assert.equal(asset.provenance.licence, 'CC0-1.0', asset.id);
        }
        const licences = AUDIO_MANIFEST.assets.map(asset => asset.provenance.licence);
        assert.ok(licences.includes('CC-BY-4.0'));
        for (const chapter of AUDIO_MANIFEST.chapters) {
            assert.deepEqual(chapter.files.filter(entry => entry.id === null).map(entry => entry.file).sort(), ['CREDITS.json', 'LICENSE.txt'], chapter.id);
        }
        assert.equal(licenceInfo('CC-BY-4.0').attribution, true);
        assert.equal(licenceInfo('CC0-1.0').attribution, false);
        assert.equal(familyForGenre('cosy-mystery'), 'intrigue');
        assert.equal(familyForGenre('weird-west'), 'frontier');
        assert.equal(isMp3Bytes(makeMp3Bytes(3)), true);
        assert.equal(isMp3Bytes(Buffer.from([0xff, 0xfb, 0x90, 0x00])), true);
        assert.equal(isMp3Bytes(Buffer.from('<html>')), false);
    });

    it('stays silent, not broken, while the bundled MP3 files are missing', () => {
        assert.ok(fs.readdirSync(coreDir, { recursive: true }).every(name => !String(name).endsWith('.mp3')));
        const catalogue = audioCatalogue({ dataRoot });
        assert.equal(catalogue.tracks.length, 0);
        assert.equal(catalogue.coreInstalled, 0);
        assert.equal(resolveCoreAudioFile('music', 'hall-v1.mp3'), null);
    });

    it('serves bundled sounds as audio/mpeg with ranges and caching, and rejects path tricks', async () => {
        const tap = makeMp3Bytes(1, 96);
        fs.writeFileSync(path.join(coreDir, 'sfx', 'ui-tap.mp3'), tap);
        fs.writeFileSync(path.join(coreDir, 'music', 'hall-v1.mp3'), makeMp3Bytes(2, 128));
        fs.writeFileSync(path.join(dataRoot, 'secret.mp3'), makeMp3Bytes(9));

        const ok = await httpRequest(api.baseUrl, 'GET', '/api/boxes-and-kitties/audio/core/sfx/ui-tap.mp3');
        assert.equal(ok.status, 200);
        assert.equal(ok.headers['content-type'], 'audio/mpeg');
        assert.equal(ok.headers['accept-ranges'], 'bytes');
        assert.equal(ok.headers['cache-control'], 'private, max-age=86400');
        assert.equal(ok.headers['x-content-type-options'], 'nosniff');
        assert.deepEqual(ok.raw, tap);

        const ranged = await httpRequest(api.baseUrl, 'GET', '/api/boxes-and-kitties/audio/core/sfx/ui-tap.mp3', undefined, { Range: 'bytes=0-9' });
        assert.equal(ranged.status, 206);
        assert.equal(ranged.raw.length, 10);

        for (const tricky of [
            '/api/boxes-and-kitties/audio/core/sfx/..%2F..%2Fsecret.mp3',
            '/api/boxes-and-kitties/audio/core/sfx/%2e%2e%2fsecret.mp3',
            '/api/boxes-and-kitties/audio/core/..%2Fsfx/ui-tap.mp3',
            '/api/boxes-and-kitties/audio/core/sfx/not-in-manifest-v1.mp3',
            '/api/boxes-and-kitties/audio/core/music/ui-tap.mp3',
            '/api/boxes-and-kitties/audio/pack/audio-sfx-extended/sfx/..%2F..%2F..%2Fsecret.mp3',
            '/api/boxes-and-kitties/audio/pack/..%2Fart-packs/sfx/act-break-v1.mp3',
        ]) {
            const response = await httpRequest(api.baseUrl, 'GET', tricky);
            assert.equal(response.status, 404, tricky);
            assert.notDeepEqual(response.raw, makeMp3Bytes(9), tricky);
        }

        const catalogue = audioCatalogue({ dataRoot });
        assert.equal(catalogue.coreInstalled, 2);
        const hall = catalogue.tracks.find(track => track.id === 'music-core-hall-v1');
        assert.equal(hall.url, '/api/boxes-and-kitties/audio/core/music/hall-v1.mp3');
        assert.equal(hall.mood, 'hall');
        assert.equal(hall.credit.licence, 'CC0-1.0');
    });

    it('downloads an audio pack through the streamed checker and lists it with CC BY credits', async () => {
        assert.equal(listAudioPacks({ dataRoot }).packs.find(pack => pack.id === SFX_CHAPTER).installed, false);
        const result = await downloadAudioChapter(SFX_CHAPTER, { dataRoot });
        assert.equal(result.ok, true);
        assert.equal(isAudioChapterInstalled(SFX_CHAPTER, dataRoot), true);
        const request = packServer.requests.find(entry => entry.path === `/${sfxFixture.spec.archive}`);
        assert.match(request.userAgent, /Neconyan-BoxesAndKitties/);
        const receipt = JSON.parse(fs.readFileSync(path.join(audioPacksRoot(dataRoot), SFX_CHAPTER, '.pack.json'), 'utf8'));
        assert.equal(receipt.schema, 'bk.audio-pack-receipt/1');

        const catalogue = audioCatalogue({ dataRoot });
        const actBreak = catalogue.tracks.find(track => track.id === ACT_BREAK);
        assert.equal(actBreak.url, `/api/boxes-and-kitties/audio/pack/${SFX_CHAPTER}/sfx/${AUDIO_CHAPTER_MAP.get(SFX_CHAPTER).files[firstTrackIndex(AUDIO_CHAPTER_MAP.get(SFX_CHAPTER))].file}`);
        const served = await httpRequest(api.baseUrl, 'GET', actBreak.url);
        assert.equal(served.status, 200);
        assert.equal(served.headers['content-type'], 'audio/mpeg');

        const credits = await httpRequest(api.baseUrl, 'GET', '/api/boxes-and-kitties/audio/credits');
        assert.equal(credits.status, 200);
        const credit = credits.body.tracks.find(track => track.id === ACT_BREAK);
        assert.equal(credit.author, 'Fixture Composer');
        assert.equal(credit.licence, 'CC-BY-4.0');
        assert.equal(credit.licenceTitle, 'CC BY 4.0');
        assert.equal(credit.attributionRequired, true);
        assert.equal(credit.sourceUrl, 'https://example.org/act-break');
        assert.equal(credit.chapterTitle, AUDIO_CHAPTER_MAP.get(SFX_CHAPTER).title);
        const ccBy = credits.body.licences.find(entry => entry.id === 'CC-BY-4.0');
        assert.equal(ccBy.count, 1);
        assert.ok(credits.body.tracks.some(track => track.chapterTitle === 'Bundled sounds'));

        const removed = await removeAudioChapter(SFX_CHAPTER, { dataRoot });
        assert.ok(removed);
        assert.equal(isAudioChapterInstalled(SFX_CHAPTER, dataRoot), false);
    });

    it('refuses archives that carry a non-MP3 file, a path escape or a bad checksum', async () => {
        const chapter = AUDIO_CHAPTER_MAP.get(FANTASY_CHAPTER);
        const files = chapterFiles(FANTASY_CHAPTER, 40);
        const track = firstTrackIndex(chapter);
        const cases = [
            { label: 'html in an mp3', files: files.map((entry, index) => (index === track ? { ...entry, data: Buffer.from('<html>not audio</html>') } : entry)), code: 'audio_archive_unsafe' },
            { label: 'path escape', files: files.map((entry, index) => (index === track ? { ...entry, name: `../${entry.file}` } : entry)), code: 'audio_archive_unsafe' },
            { label: 'credits not json', files: files.map(entry => (entry.file === 'CREDITS.json' ? { ...entry, data: Buffer.from('[1, 2]') } : entry)), code: 'audio_archive_unsafe' },
            { label: 'licence with a NUL byte', files: files.map(entry => (entry.file === 'LICENSE.txt' ? { ...entry, data: Buffer.from('text\u0000more') } : entry)), code: 'audio_archive_unsafe' },
            { label: 'sub-folder', files: files.map((entry, index) => (index === track ? { ...entry, name: `music/${entry.file}` } : entry)), code: 'audio_archive_unsafe' },
            { label: 'unknown extension', files: [...files, { file: 'extra.wav', id: null, data: makeMp3Bytes(77) }], code: 'audio_archive_unsafe' },
            { label: 'symlink', files: files.map((entry, index) => (index === track ? { ...entry, unixMode: 0o120777 } : entry)), code: 'audio_archive_unsafe' },
            { label: 'checksum', files, tamperSha: true, code: 'audio_checksum_mismatch' },
        ];
        for (const entry of cases) {
            const fixture = buildPackFixture(chapter, entry.files, { tamperSha: entry.tamperSha });
            packServer.routes.set(`/${fixture.spec.archive}`, fixture.zip);
            audioTesting.setChapterOverrides({ [FANTASY_CHAPTER]: fixture.spec });
            await assert.rejects(downloadAudioChapter(FANTASY_CHAPTER, { dataRoot }), error => error.code === entry.code, entry.label);
            assert.equal(isAudioChapterInstalled(FANTASY_CHAPTER, dataRoot), false, entry.label);
            assert.equal(fs.existsSync(path.join(audioPacksRoot(dataRoot), '..', files[track].file)), false, entry.label);
        }
        const leftovers = fs.readdirSync(audioPacksRoot(dataRoot)).filter(name => name.startsWith('.tmp-'));
        assert.deepEqual(leftovers, []);
    });

    it('keeps music and effects on by default and validates sound settings', async () => {
        assert.equal(AUDIO_SETTINGS_DEFAULTS.musicEnabled, true);
        assert.equal(AUDIO_SETTINGS_DEFAULTS.sfxEnabled, true);
        assert.deepEqual(normaliseAudioSettings({ music: 33, muted: true }, { sfx: 10 }), {
            ...AUDIO_SETTINGS_DEFAULTS, music: 35, muted: true, sfx: 10,
        });
        assert.equal(isAudioSettingsPatch({ master: 120 }), false);
        assert.equal(isAudioSettingsPatch({ volume: 5 }), false);
        assert.equal(isAudioSettingsPatch({ musicEnabled: 'yes' }), false);
        assert.equal(isAudioSettingsPatch({ optionalAssetsPromptDismissed: 'art-1.1.0+audio-1.0.0' }), true);

        const read = await httpRequest(api.baseUrl, 'GET', '/api/boxes-and-kitties/settings');
        assert.equal(read.status, 200);
        assert.deepEqual(read.body.values.audio, AUDIO_SETTINGS_DEFAULTS);
        const saved = await httpRequest(api.baseUrl, 'PUT', '/api/boxes-and-kitties/settings', {
            revision: read.body.revision,
            patch: { audio: { muted: true, music: 60 } },
        });
        assert.equal(saved.status, 200);
        assert.equal(saved.body.values.audio.muted, true);
        assert.equal(saved.body.values.audio.music, 60);
        assert.equal(saved.body.values.audio.sfx, AUDIO_SETTINGS_DEFAULTS.sfx);
        const refused = await httpRequest(api.baseUrl, 'PUT', '/api/boxes-and-kitties/settings', {
            revision: saved.body.revision,
            patch: { audio: { loudness: 3 } },
        });
        assert.equal(refused.status, 400);
        assert.equal(refused.body.error, 'bad_audio_settings');
    });
});
