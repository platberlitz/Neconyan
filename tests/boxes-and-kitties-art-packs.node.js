import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import express from 'express';

import {
    ALLOWED_DOWNLOAD_HOSTS,
    ART_MANIFEST,
    ART_MANIFEST_ACTUAL_SHA256,
    ART_MANIFEST_SHA256,
    ASSET_MAP,
    CHAPTER_MAP,
    CORE_IMG_DIR,
    artPacksRoot,
    artTesting,
    chapterDir,
    downloadChapter,
    extractVerifiedArchive,
    houseGmArtSprites,
    isAllowedArtHost,
    isChapterInstalled,
    listArtPacks,
    removeChapter,
    resolveArtAsset,
    validateZipEntryName,
} from '../src/boxes-and-kitties/art/packs.js';
import { router as bkRouter } from '../src/endpoints/boxes-and-kitties.js';

// Minimal valid 1x1 lossless WebP payload (distinct per tag by trailing RIFF chunk or different pixel).
function makeWebpBytes(seed = 0) {
    // 1x1 VP8L WebP with RGBA pixel determined by seed.
    const buf = Buffer.from([
        0x52, 0x49, 0x46, 0x46, // RIFF
        0x1a, 0x00, 0x00, 0x00, // file size - 8 = 26
        0x57, 0x45, 0x42, 0x50, // WEBP
        0x56, 0x50, 0x38, 0x4c, // VP8L
        0x0d, 0x00, 0x00, 0x00, // chunk size = 13
        0x2f, 0x00, 0x00, 0x00, 0x00, // signature + 1x1
        0x07, 0x10, 0x11, 0x11, 0x88, 0x88, 0xfe, 0x07,
        0x00,
    ]);
    // Put a deterministic byte inside the VP8L padding byte so each fixture file has unique hash & size.
    const pad = Buffer.alloc((seed % 7) + 1, seed & 0xff);
    return Buffer.concat([buf, pad]);
}

function crc32(buffer) {
    let crc = 0xffffffff;
    for (let i = 0; i < buffer.length; i++) {
        crc ^= buffer[i];
        for (let bit = 0; bit < 8; bit++) {
            crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
        }
    }
    return (crc ^ 0xffffffff) >>> 0;
}

// Build a real stored (method 0) ZIP buffer matching yauzl's strict parser.
function buildStoredZip(entries) {
    const locals = [];
    const centrals = [];
    let offset = 0;

    for (const item of entries) {
        const nameBuf = Buffer.from(item.name, 'utf8');
        const data = Buffer.isBuffer(item.data) ? item.data : Buffer.from(item.data);
        const checksum = crc32(data);
        const externalAttr = item.unixMode ? ((item.unixMode & 0xffff) << 16) : 0;

        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(0, 6);
        local.writeUInt16LE(0, 8); // stored
        local.writeUInt16LE(0, 10);
        local.writeUInt16LE(0, 12);
        local.writeUInt32LE(checksum, 14);
        local.writeUInt32LE(data.length, 18);
        local.writeUInt32LE(data.length, 22);
        local.writeUInt16LE(nameBuf.length, 26);
        local.writeUInt16LE(0, 28);
        locals.push(local, nameBuf, data);

        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(0x0314, 4); // version made by Unix
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(0, 8);
        central.writeUInt16LE(0, 10); // stored
        central.writeUInt16LE(0, 12);
        central.writeUInt16LE(0, 14);
        central.writeUInt32LE(checksum, 16);
        central.writeUInt32LE(data.length, 20);
        central.writeUInt32LE(data.length, 24);
        central.writeUInt16LE(nameBuf.length, 28);
        central.writeUInt16LE(0, 30);
        central.writeUInt16LE(0, 32);
        central.writeUInt16LE(0, 34);
        central.writeUInt16LE(0, 36);
        central.writeUInt32LE(externalAttr >>> 0, 38);
        central.writeUInt32LE(offset, 42);
        centrals.push(central, nameBuf);

        offset += local.length + nameBuf.length + data.length;
    }

    const centralBuf = Buffer.concat(centrals);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(centralBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(0, 20);

    return Buffer.concat([...locals, centralBuf, eocd]);
}

function sha256(buf) {
    return crypto.createHash('sha256').update(buf).digest('hex');
}

function buildChapterFixture(chapterId, fileNames) {
    const fileSpecs = [];
    const zipEntries = [];
    fileNames.forEach((file, index) => {
        const data = makeWebpBytes(index + 1);
        fileSpecs.push({ file, bytes: data.length, sha256: sha256(data) });
        zipEntries.push({ name: file, data });
    });
    const zipBuffer = buildStoredZip(zipEntries);
    const base = CHAPTER_MAP.get(chapterId);
    return {
        zipBuffer,
        spec: {
            archive: base.archive,
            bytes: zipBuffer.length,
            sha256: sha256(zipBuffer),
            fileCount: fileSpecs.length,
            assetCount: base.assetCount,
            files: fileSpecs,
        },
    };
}

async function httpRequest(baseUrl, method, urlPath, body) {
    return new Promise((resolve, reject) => {
        const target = new URL(urlPath, baseUrl);
        const payload = body === undefined ? null : JSON.stringify(body);
        const req = http.request({
            hostname: target.hostname,
            port: target.port,
            path: target.pathname + target.search,
            method,
            headers: payload
                ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
                : {},
        }, (res) => {
            const chunks = [];
            res.on('data', chunk => chunks.push(chunk));
            res.on('end', () => {
                const raw = Buffer.concat(chunks);
                let json = null;
                if (String(res.headers['content-type'] || '').includes('application/json')) {
                    try {
                        json = JSON.parse(raw.toString('utf8'));
                    } catch {
                        json = null;
                    }
                }
                resolve({ status: res.statusCode, headers: res.headers, body: raw, json });
            });
        });
        req.on('error', reject);
        if (payload) req.write(payload);
        req.end();
    });
}

describe('Boxes & Kitties downloadable art packs (M4.1)', () => {
    let tempDataRoot;
    let userRoot;
    let packServer;
    let packBaseUrl;
    let apiServer;
    let apiBaseUrl;
    let prevDataRoot;
    const servedZips = new Map();
    const requestCounts = new Map();

    const hfFixture = buildChapterFixture(
        'genre-high-fantasy',
        CHAPTER_MAP.get('genre-high-fantasy').files.map(file => file.file),
    );
    const coversFixture = buildChapterFixture(
        'covers',
        CHAPTER_MAP.get('covers').files.map(file => file.file),
    );
    const gmFixture = buildChapterFixture(
        'gm',
        CHAPTER_MAP.get('gm').files.map(file => file.file),
    );

    before(async () => {
        tempDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-art-packs-'));
        userRoot = path.join(tempDataRoot, 'default-user');
        fs.mkdirSync(userRoot, { recursive: true });
        prevDataRoot = global.DATA_ROOT;
        global.DATA_ROOT = tempDataRoot;

        servedZips.set(`/${CHAPTER_MAP.get('genre-high-fantasy').archive}`, hfFixture.zipBuffer);
        servedZips.set(`/${CHAPTER_MAP.get('covers').archive}`, coversFixture.zipBuffer);
        servedZips.set(`/${CHAPTER_MAP.get('gm').archive}`, gmFixture.zipBuffer);

        packServer = http.createServer((req, res) => {
            const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
            requestCounts.set(pathname, (requestCounts.get(pathname) || 0) + 1);
            const payload = servedZips.get(pathname);
            if (!payload) {
                res.statusCode = 404;
                res.end('not found');
                return;
            }
            // Small delay on genre-high-fantasy so concurrent download dedupe test hits the same in-flight promise.
            const delayMs = pathname.includes('genre-high-fantasy') ? 60 : 0;
            setTimeout(() => {
                res.statusCode = 200;
                res.setHeader('Content-Type', 'application/zip');
                res.setHeader('Content-Length', String(payload.length));
                res.end(payload);
            }, delayMs);
        });
        await new Promise(resolve => packServer.listen(0, '127.0.0.1', resolve));
        const packAddr = packServer.address();
        packBaseUrl = `http://127.0.0.1:${packAddr.port}`;

        const app = express();
        app.use(express.json());
        app.use((req, _res, next) => {
            req.user = {
                profile: { handle: 'default-user' },
                directories: { root: userRoot },
            };
            next();
        });
        app.use('/api/boxes-and-kitties', bkRouter);
        apiServer = http.createServer(app);
        await new Promise(resolve => apiServer.listen(0, '127.0.0.1', resolve));
        const apiAddr = apiServer.address();
        apiBaseUrl = `http://127.0.0.1:${apiAddr.port}`;
    });

    after(async () => {
        artTesting.reset();
        global.DATA_ROOT = prevDataRoot;
        packServer.closeAllConnections?.();
        apiServer.closeAllConnections?.();
        await new Promise(resolve => packServer.close(resolve));
        await new Promise(resolve => apiServer.close(resolve));
        fs.rmSync(tempDataRoot, { recursive: true, force: true });
    });

    it('bundles the verified v1.0.0 manifest (fetching published v1.3.0 release assets) with 18 chapters, 1033 files, and 19 core WebPs on disk', () => {
        assert.equal(ART_MANIFEST.schema, 'bk.art-manifest/1');
        assert.equal(ART_MANIFEST.artVersion, '1.0.0');
        assert.equal(ART_MANIFEST.releaseTag, 'v1.3.0');
        assert.equal(ART_MANIFEST.catalogue?.revision, 4);
        assert.equal(ART_MANIFEST_ACTUAL_SHA256, ART_MANIFEST_SHA256);
        assert.equal(ART_MANIFEST_SHA256, '5e0acf89d6e5dcbaa02f209eb55a53d37fc230e4e737afa1c26685607b17e3da');
        assert.equal(ART_MANIFEST.chapters.length, 18);
        assert.equal(ART_MANIFEST.counts.chapterFiles, 1033);
        assert.equal(ART_MANIFEST.counts.phonePortraitRenditions, 16);

        for (const chapter of ART_MANIFEST.chapters) {
            assert.equal(Number.isInteger(chapter.bytes) && chapter.bytes > 0, true, `Invalid bytes on ${chapter.id}`);
            assert.match(String(chapter.sha256 || ''), /^[0-9a-f]{64}$/, `Invalid sha256 on ${chapter.id}`);
            if (Object.hasOwn(chapter, 'zipBytes')) {
                assert.equal(chapter.bytes, chapter.zipBytes, `Stale chapter.bytes vs zipBytes on ${chapter.id}`);
            }
            if (Object.hasOwn(chapter, 'zipSha256')) {
                assert.equal(chapter.sha256, chapter.zipSha256, `Stale chapter.sha256 vs zipSha256 on ${chapter.id}`);
            }
            if (Object.hasOwn(chapter, 'totalBytes')) {
                assert.equal(chapter.totalBytes, chapter.bytes, `Mismatched totalBytes vs bytes on ${chapter.id}`);
            }
            assert.equal(chapter.url, `${ART_MANIFEST.baseUrl}/${chapter.archive}`, `Unexpected URL on ${chapter.id}`);
        }

        const totalFiles = ART_MANIFEST.chapters.reduce((sum, chapter) => sum + chapter.files.length, 0);
        assert.equal(totalFiles, 1033);

        const coreFiles = ART_MANIFEST.assets.filter(asset => asset.coreFile).map(asset => asset.coreFile);
        assert.equal(coreFiles.length, 19);
        assert.equal(ART_MANIFEST.core.files.length, 19);
        for (const entry of ART_MANIFEST.core.files) {
            const full = path.join(CORE_IMG_DIR, entry.file);
            assert.equal(fs.existsSync(full), true, `Missing core WebP: ${entry.file}`);
            const data = fs.readFileSync(full);
            assert.equal(data.length, entry.bytes, `Core WebP byte count mismatch: ${entry.file}`);
            assert.equal(sha256(data), entry.sha256, `Core WebP SHA-256 mismatch: ${entry.file}`);
        }
    });

    it('enforces the strict GitHub release host allowlist and rejects arbitrary hosts', async () => {
        assert.deepEqual(ALLOWED_DOWNLOAD_HOSTS, [
            'github.com',
            'objects.githubusercontent.com',
            'release-assets.githubusercontent.com',
        ]);
        assert.equal(isAllowedArtHost('github.com'), true);
        assert.equal(isAllowedArtHost('objects.githubusercontent.com'), true);
        assert.equal(isAllowedArtHost('release-assets.githubusercontent.com'), true);
        assert.equal(isAllowedArtHost('evil.example.com'), false);
        assert.equal(isAllowedArtHost('github.com.evil.example'), false);
        assert.equal(isAllowedArtHost('127.0.0.1'), false);

        await assert.rejects(
            () => downloadChapter('genre-high-fantasy', {
                dataRoot: tempDataRoot,
                baseUrl: 'https://evil.example.com/art',
                allowLocalhost: false,
            }),
            (err) => err?.code === 'art_host_disallowed' && err?.status === 403,
        );
    });

    it('rejects zip-slip, absolute paths, symlinks, and non-.webp entries during extraction', async () => {
        assert.equal(validateZipEntryName('bg-hf-royal-road.webp'), true);
        assert.equal(validateZipEntryName('../escape.webp'), false);
        assert.equal(validateZipEntryName('/etc/passwd.webp'), false);
        assert.equal(validateZipEntryName('sub/bg.webp'), false);
        assert.equal(validateZipEntryName('bg\\evil.webp'), false);
        assert.equal(validateZipEntryName('script.js'), false);

        const expectedFile = { file: 'bg-hf-royal-road.webp', bytes: 10, sha256: sha256(Buffer.alloc(10, 1)) };
        const fakeChapter = { id: 'genre-high-fantasy', bytes: 10, fileCount: 1, files: [expectedFile] };

        const cases = [
            { label: 'zip-slip', entries: [{ name: '../escape.webp', data: Buffer.alloc(10, 1) }] },
            { label: 'absolute', entries: [{ name: '/tmp/evil.webp', data: Buffer.alloc(10, 1) }] },
            { label: 'non-webp', entries: [{ name: 'readme.txt', data: Buffer.from('nope') }] },
            { label: 'symlink', entries: [{ name: 'bg-hf-royal-road.webp', data: Buffer.alloc(10, 1), unixMode: 0o120777 }] },
            { label: 'unexpected file', entries: [{ name: 'other-file.webp', data: Buffer.alloc(10, 1) }] },
            { label: 'tampered file hash', entries: [{ name: 'bg-hf-royal-road.webp', data: Buffer.alloc(10, 2) }] },
        ];

        for (const testCase of cases) {
            const stage = path.join(tempDataRoot, `stage-${testCase.label.replace(/\s+/g, '-')}`);
            const zip = buildStoredZip(testCase.entries);
            await assert.rejects(
                () => extractVerifiedArchive(zip, fakeChapter, stage),
                (err) => err?.status === 422 && (err.code === 'art_archive_unsafe' || err.code === 'art_checksum_mismatch'),
                `Expected rejection for ${testCase.label}`,
            );
            fs.rmSync(stage, { recursive: true, force: true });
        }
    });

    it('rejects a tampered archive SHA-256 before unpacking and leaves cache clean', async () => {
        const tampered = Buffer.from(hfFixture.zipBuffer);
        tampered[tampered.length - 1] ^= 0xff;
        const archivePath = `/${CHAPTER_MAP.get('genre-high-fantasy').archive}`;
        servedZips.set(archivePath, tampered);

        artTesting.setChapterOverrides({ 'genre-high-fantasy': hfFixture.spec });
        artTesting.setDownloadOverride({ baseUrl: packBaseUrl, allowLocalhost: true });

        try {
            await assert.rejects(
                () => downloadChapter('genre-high-fantasy', { dataRoot: tempDataRoot }),
                (err) => err?.code === 'art_checksum_mismatch' && err?.status === 422,
            );
            assert.equal(isChapterInstalled('genre-high-fantasy', tempDataRoot), false);
            assert.equal(fs.existsSync(chapterDir('genre-high-fantasy', tempDataRoot)), false);
        } finally {
            servedZips.set(archivePath, hfFixture.zipBuffer);
            artTesting.reset();
        }
    });

    it('downloads, verifies, extracts atomically under DATA_ROOT/_cache, and dedupes concurrent requests', async () => {
        const archivePath = `/${CHAPTER_MAP.get('genre-high-fantasy').archive}`;
        requestCounts.set(archivePath, 0);

        artTesting.setChapterOverrides({
            'genre-high-fantasy': hfFixture.spec,
            covers: coversFixture.spec,
            gm: gmFixture.spec,
        });
        artTesting.setDownloadOverride({ baseUrl: packBaseUrl, allowLocalhost: true });

        try {
            const [first, second] = await Promise.all([
                downloadChapter('genre-high-fantasy', { dataRoot: tempDataRoot }),
                downloadChapter('genre-high-fantasy', { dataRoot: tempDataRoot }),
            ]);
            assert.equal(first.ok, true);
            assert.equal(second.ok, true);
            assert.equal(requestCounts.get(archivePath), 1, 'Concurrent downloads must deduplicate to 1 HTTP request');
            assert.equal(isChapterInstalled('genre-high-fantasy', tempDataRoot), true);

            // Stored in shared _cache outside user account root.
            const expectedRoot = path.join(tempDataRoot, '_cache', 'boxes-and-kitties', 'art-packs', ART_MANIFEST.artVersion);
            assert.equal(artPacksRoot(tempDataRoot), expectedRoot);
            assert.equal(fs.existsSync(path.join(expectedRoot, 'genre-high-fantasy', '.pack.json')), true);
            assert.equal(fs.existsSync(path.join(userRoot, 'boxes-and-kitties', 'art-packs')), false);

            // Download covers (with phone portrait renditions) and gm pack too.
            await downloadChapter('covers', { dataRoot: tempDataRoot });
            await downloadChapter('gm', { dataRoot: tempDataRoot });

            const listing = listArtPacks({ dataRoot: tempDataRoot });
            assert.equal(listing.version, '1.0.0');
            assert.equal(listing.installedCount, 3);
            assert.equal(listing.totalChapters, 18);

            // Asset fallback order: phone-portrait -> full pack -> core -> graceful fallback -> 404.
            const phoneCover = resolveArtAsset('cover-lantern-below', { variant: 'phone', dataRoot: tempDataRoot });
            assert.equal(phoneCover.source, 'pack-phone');
            assert.equal(phoneCover.fileName, 'cover-lantern-below-720x1280.webp');

            const fullCover = resolveArtAsset('cover-lantern-below', { variant: 'full', dataRoot: tempDataRoot });
            assert.equal(fullCover.source, 'pack');
            assert.equal(fullCover.fileName, 'cover-lantern-below.webp');

            const installedBg = resolveArtAsset('bg-hf-throne-hall', { dataRoot: tempDataRoot });
            assert.equal(installedBg.source, 'pack');

            // House GM sprites upgrade to all 12 expressions when gm pack is installed.
            const beauSprites = houseGmArtSprites('beau', { dataRoot: tempDataRoot });
            assert.ok(beauSprites);
            assert.equal(beauSprites.smug, 'api/boxes-and-kitties/art/asset/gm-beau-smug');
            assert.equal(beauSprites.mourning, 'api/boxes-and-kitties/art/asset/gm-beau-mourning');

            // Uninstalled genre background gracefully falls back to bundled core background when available.
            const fallbackBg = resolveArtAsset('bg-so-airlock-corridor', { dataRoot: tempDataRoot });
            assert.equal(fallbackBg.source, 'core-fallback');
            assert.equal(fallbackBg.fileName, 'bg-so-command-bridge.webp');

            // Remove covers and verify ending plate returns art_not_installed.
            const removed = await removeChapter('covers', { dataRoot: tempDataRoot });
            assert.equal(removed.removed, true);
            assert.equal(isChapterInstalled('covers', tempDataRoot), false);
            const missingEnding = resolveArtAsset('ending-triumph', { dataRoot: tempDataRoot });
            assert.equal(missingEnding.error, 'art_not_installed');
            assert.equal(missingEnding.chapter, 'covers');

            // Remove gm pack and verify graceful GM fallback to core face.
            await removeChapter('gm', { dataRoot: tempDataRoot });
            assert.equal(houseGmArtSprites('beau', { dataRoot: tempDataRoot }), null);
            const fallbackGm = resolveArtAsset('gm-beau-smug', { dataRoot: tempDataRoot });
            assert.equal(fallbackGm.source, 'core-fallback');
            assert.equal(fallbackGm.fileName, 'gm-beau-pleased.webp');
        } finally {
            await removeChapter('genre-high-fantasy', { dataRoot: tempDataRoot });
            await removeChapter('covers', { dataRoot: tempDataRoot });
            await removeChapter('gm', { dataRoot: tempDataRoot });
            artTesting.reset();
        }
    });

    it('P1-61: a removal issued during a pending download is never undone by it', async () => {
        artTesting.setChapterOverrides({ 'genre-high-fantasy': hfFixture.spec });
        artTesting.setDownloadOverride({ baseUrl: packBaseUrl, allowLocalhost: true });
        try {
            const pending = downloadChapter('genre-high-fantasy', { dataRoot: tempDataRoot });
            const removed = await removeChapter('genre-high-fantasy', { dataRoot: tempDataRoot });
            assert.equal(removed.ok, true);
            assert.equal((await pending).ok, true);
            assert.equal(fs.existsSync(path.join(artPacksRoot(tempDataRoot), 'genre-high-fantasy')), false, 'nothing is left on disk');
            assert.equal(isChapterInstalled('genre-high-fantasy', tempDataRoot), false);
            assert.equal(listArtPacks({ dataRoot: tempDataRoot }).packs.find(pack => pack.id === 'genre-high-fantasy').installed, false);
        } finally {
            await removeChapter('genre-high-fantasy', { dataRoot: tempDataRoot });
            artTesting.reset();
        }
    });

    it('serves art pack routes and refuses user-supplied download URLs', async () => {
        artTesting.setChapterOverrides({ covers: coversFixture.spec });
        artTesting.setDownloadOverride({ baseUrl: packBaseUrl, allowLocalhost: true });

        try {
            // GET /art/packs
            const listBefore = await httpRequest(apiBaseUrl, 'GET', '/api/boxes-and-kitties/art/packs');
            assert.equal(listBefore.status, 200);
            assert.equal(listBefore.json.version, '1.0.0');
            assert.equal(listBefore.json.totalChapters, 18);

            // POST /art/packs/:chapter/download rejects arbitrary body fields (never accepts user URL!)
            const rejected = await httpRequest(apiBaseUrl, 'POST', '/api/boxes-and-kitties/art/packs/covers/download', {
                url: 'https://evil.example.com/covers.zip',
            });
            assert.equal(rejected.status, 400);

            // POST /art/packs/covers/download with empty body succeeds
            const dl = await httpRequest(apiBaseUrl, 'POST', '/api/boxes-and-kitties/art/packs/covers/download', {});
            assert.equal(dl.status, 200);
            assert.equal(dl.json.ok, true);
            assert.equal(dl.json.pack.installed, true);

            // GET /art/asset/:id?variant=phone serves pack-phone rendition
            const phoneAsset = await httpRequest(apiBaseUrl, 'GET', '/api/boxes-and-kitties/art/asset/keyart-table?variant=phone');
            assert.equal(phoneAsset.status, 200);
            assert.equal(phoneAsset.headers['content-type'], 'image/webp');
            assert.equal(phoneAsset.headers['x-bk-art-source'], 'pack-phone');
            assert.ok(phoneAsset.body.length > 0);

            // GET /art/asset/:id serves full rendition
            const fullAsset = await httpRequest(apiBaseUrl, 'GET', '/api/boxes-and-kitties/art/asset/keyart-table');
            assert.equal(fullAsset.status, 200);
            assert.equal(fullAsset.headers['x-bk-art-source'], 'pack');

            // DELETE /art/packs/covers cleans up
            const del = await httpRequest(apiBaseUrl, 'DELETE', '/api/boxes-and-kitties/art/packs/covers');
            assert.equal(del.status, 200);
            assert.equal(del.json.removed, true);

            // Now uninstalled asset with no core fallback returns 404 JSON
            const afterDel = await httpRequest(apiBaseUrl, 'GET', '/api/boxes-and-kitties/art/asset/ending-triumph');
            assert.equal(afterDel.status, 404);
            assert.equal(afterDel.json.error, 'art_not_installed');

            // Bundled core asset still serves cleanly
            const coreAsset = await httpRequest(apiBaseUrl, 'GET', '/api/boxes-and-kitties/art/asset/gm-beau-neutral');
            assert.equal(coreAsset.status, 200);
            assert.equal(coreAsset.headers['x-bk-art-source'], 'core');
            assert.ok(ASSET_MAP.has('gm-beau-neutral'));
        } finally {
            await removeChapter('covers', { dataRoot: tempDataRoot });
            artTesting.reset();
        }
    });
});
