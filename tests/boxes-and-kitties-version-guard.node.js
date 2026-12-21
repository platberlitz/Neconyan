import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { ART_MANIFEST, ART_MANIFEST_ACTUAL_SHA256, ART_MANIFEST_SHA256 } from '../src/boxes-and-kitties/art/manifest.js';
import {
    artPacksRoot,
    isChapterInstalled,
    listArtPacks,
    listOtherInstalledArtVersions,
} from '../src/boxes-and-kitties/art/packs.js';
import { AUDIO_MANIFEST, AUDIO_MANIFEST_ACTUAL_SHA256, AUDIO_MANIFEST_SHA256 } from '../src/boxes-and-kitties/audio/manifest.js';
import {
    audioPacksRoot,
    isAudioChapterInstalled,
    listAudioPacks,
    listOtherInstalledAudioVersions,
} from '../src/boxes-and-kitties/audio/packs.js';
import { CATALOGUE_VERSION, optionalAssetsCatalogue } from '../src/boxes-and-kitties/assets/optional.js';
import {
    isDevelopmentVersionName,
    isPackReceiptMatch,
    LEGACY_RELEASE_TAGS,
    scanOtherInstalledVersions,
} from '../src/boxes-and-kitties/assets/version-guard.js';

function writeChapterFiles(chapterDir, chapter, receipt) {
    fs.mkdirSync(chapterDir, { recursive: true });
    for (const file of chapter.files) {
        fs.writeFileSync(path.join(chapterDir, file.file), Buffer.alloc(file.bytes, 0x41));
    }
    if (receipt !== null) {
        fs.writeFileSync(path.join(chapterDir, '.pack.json'), JSON.stringify(receipt, null, 2) + '\n', 'utf8');
    }
}

describe('Boxes & Kitties 1.0.0 pack alignment and version-collision protection', () => {
    let tempDataRoot;

    beforeEach(() => {
        tempDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-version-guard-'));
    });

    afterEach(() => {
        fs.rmSync(tempDataRoot, { recursive: true, force: true });
    });

    it('aligns both art and audio pack versions to 1.0.0 and tracks legacy release tags for old on-disk installs', () => {
        assert.equal(ART_MANIFEST.artVersion, '1.0.0');
        assert.equal(AUDIO_MANIFEST.audioVersion, '1.0.0');
        assert.equal(CATALOGUE_VERSION, 'art-1.0.0+audio-1.0.0');
        assert.equal(ART_MANIFEST_ACTUAL_SHA256, ART_MANIFEST_SHA256);
        assert.equal(AUDIO_MANIFEST_ACTUAL_SHA256, AUDIO_MANIFEST_SHA256);

        // Current manifest still points at published GitHub releases until clean art-v1.0.0 / audio-v1.0.0 publication.
        assert.equal(ART_MANIFEST.releaseTag, 'v1.3.0');
        assert.equal(AUDIO_MANIFEST.releaseTag, 'v1.2.0');
        assert.equal(LEGACY_RELEASE_TAGS.includes('v1.0.0'), true);
        assert.equal(LEGACY_RELEASE_TAGS.includes('v1.2.0'), true);
        assert.equal(LEGACY_RELEASE_TAGS.includes('v1.3.0'), true);
        assert.equal(artPacksRoot(tempDataRoot).endsWith(path.join('art-packs', '1.0.0')), true);
        assert.equal(audioPacksRoot(tempDataRoot).endsWith(path.join('audio-packs', '1.0.0')), true);
    });

    it('rejects colliding receipts inside version 1.0.0 that carry old release tags, revisions, or checksums', () => {
        assert.deepEqual(
            isPackReceiptMatch({ version: '1.0.0', releaseTag: 'v1.0.0' }, { version: '1.0.0', releaseTag: 'v1.3.0' }),
            { ok: false, reason: 'release_tag_mismatch' },
        );
        assert.deepEqual(
            isPackReceiptMatch({ version: '1.0.0', catalogueRevision: 1 }, { version: '1.0.0', catalogueRevision: 4 }),
            { ok: false, reason: 'revision_mismatch' },
        );
        assert.deepEqual(
            isPackReceiptMatch({ version: '1.0.0', sha256: 'a'.repeat(64) }, { version: '1.0.0', sha256: 'b'.repeat(64) }),
            { ok: false, reason: 'sha256_mismatch' },
        );
        assert.deepEqual(
            isPackReceiptMatch({ version: '1.3.0' }, { version: '1.0.0' }),
            { ok: false, reason: 'version_mismatch' },
        );
        assert.deepEqual(
            isPackReceiptMatch({ version: '1.0.0' }, { version: '1.0.0', sha256: 'b'.repeat(64) }, { requireSha256: true }),
            { ok: false, reason: 'missing_sha256' },
        );
        assert.deepEqual(
            isPackReceiptMatch(
                { version: '1.0.0', releaseTag: 'v1.3.0', catalogueRevision: 4, sha256: 'b'.repeat(64) },
                { version: '1.0.0', releaseTag: 'v1.3.0', catalogueRevision: 4, sha256: 'b'.repeat(64) },
                { requireSha256: true },
            ),
            { ok: true, reason: null },
        );
    });

    it('rejects a Dec 9 art pack 1.0.0 collision on disk without deleting its files', () => {
        const chapter = ART_MANIFEST.chapters.find(item => item.id === 'covers');
        const dir = path.join(artPacksRoot(tempDataRoot), chapter.id);
        writeChapterFiles(dir, chapter, {
            schema: 'bk.art-pack-receipt/1',
            version: '1.0.0',
            releaseTag: 'v1.0.0',
            catalogueRevision: 1,
            chapter: chapter.id,
            bytes: chapter.bytes,
            sha256: '0'.repeat(64),
            fileCount: chapter.fileCount,
        });

        assert.equal(isChapterInstalled(chapter.id, tempDataRoot), false);
        assert.equal(fs.existsSync(path.join(dir, '.pack.json')), true, 'colliding files stay intact on disk');

        // A matching receipt for the real published release is accepted.
        writeChapterFiles(dir, chapter, {
            schema: 'bk.art-pack-receipt/1',
            version: '1.0.0',
            releaseTag: ART_MANIFEST.releaseTag,
            catalogueRevision: ART_MANIFEST.catalogue.revision,
            manifestSha256: ART_MANIFEST_ACTUAL_SHA256,
            chapter: chapter.id,
            bytes: chapter.bytes,
            sha256: chapter.sha256,
            fileCount: chapter.fileCount,
        });
        assert.equal(isChapterInstalled(chapter.id, tempDataRoot), true);
    });

    it('rejects an audio pack 1.0.0 receipt with a mismatched releaseTag or sha256 without touching disk', () => {
        const chapter = AUDIO_MANIFEST.chapters.find(item => item.id === 'audio-sfx-extended');
        const dir = path.join(audioPacksRoot(tempDataRoot), chapter.id);
        writeChapterFiles(dir, chapter, {
            schema: 'bk.audio-pack-receipt/1',
            version: '1.0.0',
            releaseTag: 'v1.0.0',
            chapter: chapter.id,
            bytes: chapter.bytes,
            sha256: chapter.sha256,
            fileCount: chapter.files.length,
        });

        assert.equal(isAudioChapterInstalled(chapter.id, tempDataRoot), false);
        assert.equal(fs.existsSync(path.join(dir, '.pack.json')), true);

        writeChapterFiles(dir, chapter, {
            schema: 'bk.audio-pack-receipt/1',
            version: '1.0.0',
            releaseTag: AUDIO_MANIFEST.releaseTag,
            manifestSha256: AUDIO_MANIFEST_ACTUAL_SHA256,
            chapter: chapter.id,
            bytes: chapter.bytes,
            sha256: chapter.sha256,
            fileCount: chapter.files.length,
        });
        assert.equal(isAudioChapterInstalled(chapter.id, tempDataRoot), true);
    });

    it('preserves existing 1.3.0 and development version installs and reports them read-only', async () => {
        const artParent = path.dirname(artPacksRoot(tempDataRoot));
        const audioParent = path.dirname(audioPacksRoot(tempDataRoot));

        const artChapter = ART_MANIFEST.chapters.find(item => item.id === 'covers');
        const art130Dir = path.join(artParent, '1.3.0', artChapter.id);
        const artDevDir = path.join(artParent, '1.4.0-dev', artChapter.id);
        writeChapterFiles(art130Dir, artChapter, { version: '1.3.0', chapter: artChapter.id });
        writeChapterFiles(artDevDir, artChapter, { version: '1.4.0-dev', chapter: artChapter.id });

        const audioChapter = AUDIO_MANIFEST.chapters.find(item => item.id === 'audio-sfx-extended');
        const audioDevDir = path.join(audioParent, 'local-preview', audioChapter.id);
        writeChapterFiles(audioDevDir, audioChapter, { version: 'local-preview', chapter: audioChapter.id });

        assert.equal(isDevelopmentVersionName('1.3.0'), false);
        assert.equal(isDevelopmentVersionName('1.0.0'), false);
        assert.equal(isDevelopmentVersionName('1.4.0-dev'), true);
        assert.equal(isDevelopmentVersionName('local-preview'), true);

        // Current 1.0.0 reports 0 installed without touching 1.3.0 or dev folders.
        const artList = listArtPacks({ dataRoot: tempDataRoot });
        assert.equal(artList.version, '1.0.0');
        assert.equal(artList.installedCount, 0);
        assert.deepEqual(
            listOtherInstalledArtVersions(tempDataRoot).map(entry => ({
                version: entry.version,
                isDevelopment: entry.isDevelopment,
                chapterCount: entry.chapterCount,
            })),
            [
                { version: '1.3.0', isDevelopment: false, chapterCount: 1 },
                { version: '1.4.0-dev', isDevelopment: true, chapterCount: 1 },
            ],
        );

        const audioList = listAudioPacks({ dataRoot: tempDataRoot });
        assert.equal(audioList.version, '1.0.0');
        assert.equal(audioList.installedCount, 0);
        assert.deepEqual(
            listOtherInstalledAudioVersions(tempDataRoot).map(entry => ({
                version: entry.version,
                isDevelopment: entry.isDevelopment,
                chapterCount: entry.chapterCount,
            })),
            [{ version: 'local-preview', isDevelopment: true, chapterCount: 1 }],
        );

        const optional = await optionalAssetsCatalogue({ dataRoot: tempDataRoot });
        assert.equal(optional.artVersion, '1.0.0');
        assert.equal(optional.audioVersion, '1.0.0');
        assert.equal(optional.artReleaseTag, 'v1.3.0');
        assert.equal(optional.audioReleaseTag, 'v1.2.0');
        assert.equal(optional.otherInstalledVersions.art.length, 2);
        assert.equal(optional.otherInstalledVersions.audio.length, 1);

        // Custom/dev folders and their contents remain completely intact.
        assert.equal(fs.existsSync(path.join(art130Dir, '.pack.json')), true);
        assert.equal(fs.existsSync(path.join(artDevDir, '.pack.json')), true);
        assert.equal(fs.existsSync(path.join(audioDevDir, '.pack.json')), true);

        // Unknown/temp folders are ignored by the sibling scan.
        fs.mkdirSync(path.join(artParent, '.tmp-old-cache'), { recursive: true });
        assert.equal(
            scanOtherInstalledVersions(artParent, '1.0.0', ['covers']).some(entry => entry.version.startsWith('.')),
            false,
        );
    });
});
