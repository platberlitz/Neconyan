import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { imageSize } from 'image-size';
import { Jimp, JimpMime } from '../src/jimp.js';

import { setConfigFilePath } from '../src/util.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const originalWorkingDirectory = process.cwd();
process.chdir(repoRoot);
setConfigFilePath(path.join(repoRoot, 'default', 'config.yaml'));

const {
    findPortraitFile,
    generateThumbnail,
    getThumbnailMobileRuntimeSettings,
    getThumbnailRuntimeSettings,
    invalidateThumbnail,
    publicRouter,
    router,
    setThumbnailMobileRuntimeSettings,
    setThumbnailRuntimeSettings,
    thumbnailVersions,
} = await import('../src/endpoints/thumbnails.js');
const {
    getThumbnailDimensions,
    getThumbnailMobileDimensions,
    setThumbnailDimensions,
    setThumbnailMobileDimensions,
} = await import('../src/endpoints/image-metadata.js');

const originalThumbnailSettings = getThumbnailRuntimeSettings();
const originalMobileThumbnailSettings = getThumbnailMobileRuntimeSettings();
const originalThumbnailDimensions = getThumbnailDimensions();
const originalMobileThumbnailDimensions = getThumbnailMobileDimensions();
const nativeFetch = global.fetch;
const describePosix = process.platform === 'win32' ? describe.skip : describe;

// Node's fetch cannot load the file: WASM URLs used by the Jimp codecs in Jest.
async function fetchWithFileSupport(input, init) {
    const url = input instanceof URL ? input : new URL(typeof input === 'string' ? input : input.url);
    if (url.protocol === 'file:') {
        const body = await fs.promises.readFile(fileURLToPath(url));
        return new Response(body, { headers: { 'Content-Type': 'application/wasm' } });
    }
    return nativeFetch(input, init);
}

// A real 8x8 PNG. The cached-thumbnail branch of generateThumbnail measures the file with
// image-size, so those cases need parseable bytes rather than an arbitrary marker.
const PNG_FIXTURE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAIAQMAAAD+wSzIAAAABlBMVEX///+/v7+jQ3Y5AAAADklEQVQI12P4AIX8EAgALgAD/aNpbtEAAAAASUVORK5CYII=', 'base64');
const THUMBNAIL_MARKER = PNG_FIXTURE;
const SECRET_MARKER = 'secret-outside-the-folder';

describe('thumbnail file name resolution', () => {
    let baseUrl;
    let directories;
    let server;
    let tempRoot;

    beforeAll(async () => {
        const app = express();
        app.use((request, _response, next) => {
            request.user = {
                profile: { handle: 'thumbnails-test-user' },
                directories,
            };
            next();
        });
        app.use('/thumbnail', router);

        await new Promise(resolve => {
            server = app.listen(0, '127.0.0.1', resolve);
        });
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    beforeEach(() => {
        global.fetch = fetchWithFileSupport;
        tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-thumbnails-'));
        directories = {
            root: tempRoot,
            avatars: path.join(tempRoot, 'User Avatars'),
            backgrounds: path.join(tempRoot, 'backgrounds'),
            characters: path.join(tempRoot, 'characters'),
            thumbnailsAvatar: path.join(tempRoot, 'thumbnails', 'avatar'),
            thumbnailsAvatarMobile: path.join(tempRoot, 'thumbnails', 'avatar', 'mobile'),
            thumbnailsBg: path.join(tempRoot, 'thumbnails', 'bg'),
            thumbnailsBgMobile: path.join(tempRoot, 'thumbnails', 'bg', 'mobile'),
            thumbnailsPersona: path.join(tempRoot, 'thumbnails', 'persona'),
        };
        for (const directory of Object.values(directories)) {
            fs.mkdirSync(directory, { recursive: true });
        }
        // Lives one level above the characters folder, so a successful traversal would expose it.
        fs.writeFileSync(path.join(tempRoot, 'secret.png'), SECRET_MARKER);
    });

    afterEach(() => {
        global.fetch = nativeFetch;
        setThumbnailRuntimeSettings(originalThumbnailSettings);
        setThumbnailMobileRuntimeSettings(originalMobileThumbnailSettings);
        setThumbnailDimensions(originalThumbnailDimensions);
        setThumbnailMobileDimensions(originalMobileThumbnailDimensions);
        jest.restoreAllMocks();
        fs.rmSync(tempRoot, { recursive: true, force: true });
    });

    afterAll(async () => {
        if (server) {
            await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        }
        process.chdir(originalWorkingDirectory);
    });

    function writeCharacter(name) {
        fs.writeFileSync(path.join(directories.characters, name), PNG_FIXTURE);
    }

    function writeBackground(name) {
        fs.writeFileSync(path.join(directories.backgrounds, name), PNG_FIXTURE);
    }

    /**
     * Writes a cached thumbnail whose timestamps are newer than the original, so the freshness
     * check in generateThumbnail treats it as up to date instead of regenerating it.
     * @param {string} name File name
     * @param {Buffer|string} contents File contents
     */
    function writeCachedThumbnail(name, contents = THUMBNAIL_MARKER) {
        const past = new Date(Date.now() - 60_000);
        fs.utimesSync(path.join(directories.characters, name), past, past);
        fs.writeFileSync(path.join(directories.thumbnailsAvatar, name), contents);
    }

    async function requestThumbnail(query) {
        const url = `${baseUrl}/thumbnail?${query}`;
        for (let attempt = 0; ; attempt++) {
            try {
                return await fetch(url);
            } catch (error) {
                // Undici may reuse a keep-alive socket the test server has just closed.
                if (attempt > 0 || error?.cause?.code !== 'ECONNRESET') throw error;
            }
        }
    }

    test('serves the real thumbnail when the file name arrives percent-encoded twice', async () => {
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        writeCharacter('Mara Rodriguez.png');
        writeCachedThumbnail('Mara Rodriguez.png');

        // Express decodes the query once, so the handler sees the literal "Mara%20Rodriguez.png".
        const response = await requestThumbnail('type=avatar&file=Mara%2520Rodriguez.png');

        expect(response.status).toBe(200);
        expect(Buffer.from(await response.arrayBuffer())).toEqual(THUMBNAIL_MARKER);
        expect(errorSpy).not.toHaveBeenCalled();
    });

    test.each(['desktop', 'mobile'])('validates %s cached contents when size and timestamps coincide', async preset => {
        const file = 'same-time.png';
        writeCharacter(file);
        const folder = preset === 'mobile' ? directories.thumbnailsAvatarMobile : directories.thumbnailsAvatar;
        const cachedPath = path.join(folder, file);
        const first = await new Jimp({ width: 3, height: 4, color: 0xff0000ff }).getBuffer(JimpMime.png);
        const second = await new Jimp({ width: 3, height: 4, color: 0x00ff00ff }).getBuffer(JimpMime.png);
        expect(first.length).toBe(second.length);
        expect(first).not.toEqual(second);
        const timestamp = new Date(Date.now() - 1000);
        const originalTime = new Date(timestamp.getTime() - 60000);
        fs.utimesSync(path.join(directories.characters, file), originalTime, originalTime);
        fs.writeFileSync(cachedPath, first);
        fs.utimesSync(cachedPath, timestamp, timestamp);
        const url = `${baseUrl}/thumbnail?type=avatar&file=${file}&preset=${preset}`;
        const initial = await fetch(url);
        expect(Buffer.from(await initial.arrayBuffer())).toEqual(first);
        fs.writeFileSync(cachedPath, second);
        fs.utimesSync(cachedPath, timestamp, timestamp);
        const changed = await fetch(url, { headers: { 'If-None-Match': initial.headers.get('etag'), 'Cache-Control': 'max-age=0' } });
        expect(changed.status).toBe(200);
        expect(Buffer.from(await changed.arrayBuffer())).toEqual(second);
        expect(changed.headers.get('etag')).not.toBe(initial.headers.get('etag'));
        const before = fs.statSync(cachedPath).ctimeMs;
        const unchanged = await fetch(url, { headers: { 'If-None-Match': changed.headers.get('etag'), 'Cache-Control': 'max-age=0' } });
        expect(unchanged.status).toBe(304);
        expect(fs.statSync(cachedPath).ctimeMs).toBe(before);
    });

    test.each([
        'desktop',
        'mobile',
    ])('refreshes an existing %s thumbnail after the original is replaced', async (preset) => {
        const file = 'Nori (Male).png';
        writeCharacter(file);
        setThumbnailRuntimeSettings({ enabled: true, format: 'png', quality: 100 });
        setThumbnailMobileRuntimeSettings({ enabled: true, format: 'png', quality: 100 });
        setThumbnailDimensions({ ...originalThumbnailDimensions, avatar: [6, 8] });
        setThumbnailMobileDimensions({ ...originalMobileThumbnailDimensions, avatar: [3, 4] });
        const url = `${baseUrl}/thumbnail?type=avatar&file=${encodeURIComponent(file)}&preset=${preset}`;
        const initial = await fetch(url);
        expect(initial.status).toBe(200);
        const oldBytes = Buffer.from(await initial.arrayBuffer());
        const replacement = new Jimp({ width: 8, height: 8, color: 0xff0000ff });
        const originalPath = path.join(directories.characters, file);
        fs.writeFileSync(originalPath, await replacement.getBuffer(JimpMime.png));
        const updated = new Date(Date.now() + 2000);
        fs.utimesSync(originalPath, updated, updated);

        const response = await fetch(url, { headers: { 'If-None-Match': initial.headers.get('etag'), 'Cache-Control': 'max-age=0' } });
        expect(response.status).toBe(200);
        const bytes = Buffer.from(await response.arrayBuffer());
        expect(bytes).not.toEqual(oldBytes);
        expect((await Jimp.read(bytes)).getPixelColor(0, 0)).toBe(0xff0000ff);

        // The regenerated image is reused on the next request.
        const folder = preset === 'mobile' ? directories.thumbnailsAvatarMobile : directories.thumbnailsAvatar;
        const cachedPath = path.join(folder, file);
        const past = new Date(Date.now() - 1000);
        fs.utimesSync(originalPath, past, past);
        await (await fetch(url)).arrayBuffer();
        const cachedStat = fs.statSync(cachedPath);
        const unchanged = await fetch(url, { headers: { 'If-None-Match': response.headers.get('etag'), 'Cache-Control': 'max-age=0' } });
        expect(unchanged.status).toBe(304);
        expect(fs.statSync(cachedPath).ctimeMs).toBe(cachedStat.ctimeMs);
    });

    test.each([
        ['desktop', 'mobile'],
        ['mobile', 'desktop'],
    ])('keeps background variants independent when %s is requested before %s', async (firstPreset, secondPreset) => {
        const file = 'background.png';
        writeBackground(file);
        setThumbnailRuntimeSettings({ enabled: true, format: 'png', quality: 100 });
        setThumbnailMobileRuntimeSettings({ enabled: true, format: 'jpg', quality: 82 });
        setThumbnailDimensions({ ...originalThumbnailDimensions, bg: [6, 6] });
        setThumbnailMobileDimensions({ ...originalMobileThumbnailDimensions, bg: [4, 4] });

        const responses = {};
        for (const preset of [firstPreset, secondPreset]) {
            const presetQuery = preset === 'mobile' ? '&preset=mobile' : '';
            const response = await requestThumbnail(`type=bg&file=${file}${presetQuery}`);
            responses[preset] = {
                body: Buffer.from(await response.arrayBuffer()),
                contentType: response.headers.get('content-type'),
                status: response.status,
            };
        }

        const desktopPath = path.join(directories.thumbnailsBg, file);
        const mobilePath = path.join(directories.thumbnailsBgMobile, file);
        expect(desktopPath).not.toBe(mobilePath);
        expect(fs.readFileSync(desktopPath)).toEqual(responses.desktop.body);
        expect(fs.readFileSync(mobilePath)).toEqual(responses.mobile.body);

        expect(responses.desktop.status).toBe(200);
        expect(responses.desktop.contentType).toMatch(/^image\/png\b/);
        expect(responses.desktop.body.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
        expect(imageSize(responses.desktop.body)).toMatchObject({ width: 6, height: 6, type: 'png' });

        expect(responses.mobile.status).toBe(200);
        expect(responses.mobile.contentType).toMatch(/^image\/jpeg\b/);
        expect(responses.mobile.body.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
        expect(imageSize(responses.mobile.body)).toMatchObject({ width: 4, height: 4, type: 'jpg' });

        invalidateThumbnail(directories, 'bg', file);
        expect(fs.existsSync(desktopPath)).toBe(false);
        expect(fs.existsSync(mobilePath)).toBe(false);
    });

    test('still serves correctly encoded names containing a space', async () => {
        writeCharacter('Mara Rodriguez.png');
        writeCachedThumbnail('Mara Rodriguez.png');

        const response = await requestThumbnail('type=avatar&file=Mara%20Rodriguez.png');

        expect(response.status).toBe(200);
        expect(Buffer.from(await response.arrayBuffer())).toEqual(THUMBNAIL_MARKER);
    });

    test('still serves plain names', async () => {
        writeCharacter('Alice.png');
        writeCachedThumbnail('Alice.png');

        const response = await requestThumbnail('type=avatar&file=Alice.png');

        expect(response.status).toBe(200);
        expect(Buffer.from(await response.arrayBuffer())).toEqual(THUMBNAIL_MARKER);
    });

    describePosix('POSIX file names', () => {
        test('serves and invalidates a thumbnail whose file name contains a pipe', async () => {
            const file = 'Alice | Test.png';
            writeCharacter(file);
            writeCachedThumbnail(file);

            const response = await requestThumbnail(`type=avatar&file=${encodeURIComponent(file)}`);

            expect(response.status).toBe(200);
            expect(Buffer.from(await response.arrayBuffer())).toEqual(THUMBNAIL_MARKER);

            invalidateThumbnail(directories, 'avatar', file);
            expect(fs.existsSync(path.join(directories.thumbnailsAvatar, file))).toBe(false);
        });
    });

    test('rejects a traversal hidden behind double percent-encoding', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});

        // Express decodes these to "%2E%2E%2Fsecret.png" and "..%2Fsecret.png", which survive
        // sanitize() untouched and therefore reach the decode fallback.
        for (const query of ['type=avatar&file=%252E%252E%252Fsecret.png', 'type=avatar&file=..%252Fsecret.png', 'type=avatar&file=%2500.png']) {
            const response = await requestThumbnail(query);
            expect(response.status).toBe(404);
            expect(await response.text()).not.toContain(SECRET_MARKER);
        }
    });

    test('keeps rejecting a traversal that survives the query decode', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});

        const response = await requestThumbnail('type=avatar&file=../secret.png');

        expect(response.status).toBe(403);
    });

    test('does not fail when the name contains a malformed escape sequence', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});

        const response = await requestThumbnail('type=avatar&file=missing%25.png');

        expect(response.status).toBe(404);
    });

    test('serves a name whose literal percent sign is not an escape sequence', async () => {
        writeCharacter('50% Off.png');
        writeCachedThumbnail('50% Off.png');

        const response = await requestThumbnail('type=avatar&file=50%25%20Off.png');

        expect(response.status).toBe(200);
        expect(Buffer.from(await response.arrayBuffer())).toEqual(THUMBNAIL_MARKER);
    });

    test('generateThumbnail resolves an over-encoded name to the file on disk', async () => {
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        writeCharacter('Mara Rodriguez.png');
        writeCachedThumbnail('Mara Rodriguez.png', PNG_FIXTURE);

        const result = await generateThumbnail(directories, 'avatar', 'Mara%20Rodriguez.png');

        expect(result.path).toBe(path.join(directories.thumbnailsAvatar, 'Mara Rodriguez.png'));
        expect(errorSpy).not.toHaveBeenCalled();
    });

    test('generateThumbnail prefers a literal percent name over its decoded form', async () => {
        writeCharacter('100%25.png');
        writeCharacter('100%.png');
        writeCachedThumbnail('100%25.png', PNG_FIXTURE);
        writeCachedThumbnail('100%.png', PNG_FIXTURE);

        const result = await generateThumbnail(directories, 'avatar', '100%25.png');

        expect(result.path).toBe(path.join(directories.thumbnailsAvatar, '100%25.png'));
    });

    test('generateThumbnail leaves a bare percent name untouched', async () => {
        writeCharacter('50%.png');
        writeCachedThumbnail('50%.png', PNG_FIXTURE);

        const result = await generateThumbnail(directories, 'avatar', '50%.png');

        expect(result.path).toBe(path.join(directories.thumbnailsAvatar, '50%.png'));
    });

    test('generateThumbnail never enlarges a small portrait', async () => {
        const small = new Jimp({ width: 27, height: 40, color: 0xffffffff });
        fs.writeFileSync(path.join(directories.characters, 'Small.png'), await small.getBuffer(JimpMime.png));

        const result = await generateThumbnail(directories, 'avatar', 'Small.png', true);

        expect(imageSize(fs.readFileSync(result.path))).toMatchObject({ width: 27, height: 40 });
    });

    test('generateThumbnail still fits a large portrait to the desktop box', async () => {
        const large = new Jimp({ width: 900, height: 1400, color: 0xffffffff });
        fs.writeFileSync(path.join(directories.characters, 'Large.png'), await large.getBuffer(JimpMime.png));

        const result = await generateThumbnail(directories, 'avatar', 'Large.png', true);

        expect(imageSize(fs.readFileSync(result.path))).toMatchObject({ width: 864, height: 1280 });
    }, 20000);

    test('serving a cached thumbnail does not read the file just to measure it', async () => {
        writeCharacter('Cached.png');
        writeCachedThumbnail('Cached.png', PNG_FIXTURE);
        const readSpy = jest.spyOn(fs, 'readFileSync');

        const response = await requestThumbnail('type=avatar&file=Cached.png');

        expect(response.status).toBe(200);
        expect(readSpy.mock.calls.filter(([file]) => file === path.join(directories.thumbnailsAvatar, 'Cached.png'))).toHaveLength(0);
    });

    const LONG_LIFETIME = 'private, max-age=31536000, immutable';
    const CHECKED_EACH_TIME = 'public, max-age=0';
    const solid = (color, size = 8) => new Jimp({ width: size, height: size, color }).getBuffer(JimpMime.png);
    const pixel = async response => (await Jimp.read(Buffer.from(await response.arrayBuffer()))).getPixelColor(0, 0);
    const usePng = () => {
        setThumbnailRuntimeSettings({ enabled: true, format: 'png', quality: 100 });
        setThumbnailMobileRuntimeSettings({ enabled: true, format: 'png', quality: 100 });
    };

    test.each(['', '&preset=mobile'])('lets a browser keep a picture only under its current label%s', async preset => {
        usePng();
        const file = 'Mara & Lee.png';
        const original = path.join(directories.characters, file);
        fs.writeFileSync(original, await solid(0xff0000ff));
        const query = `type=avatar&file=${encodeURIComponent(file)}${preset}`;
        const label = () => thumbnailVersions(directories, 'avatar', [file])[file];
        // The thumbnail is made by this request, so its label did not describe it yet.
        const made = await requestThumbnail(`${query}&v=${label()}`);
        expect(made.headers.get('cache-control')).toBe(CHECKED_EACH_TIME);
        expect(await pixel(made)).toBe(0xff0000ff);
        const old = label();

        const labelled = await requestThumbnail(`${query}&v=${old}`);
        expect(labelled.headers.get('cache-control')).toBe(LONG_LIFETIME);
        expect(await pixel(labelled)).toBe(0xff0000ff);
        for (const label of ['', '&v=', '&v=wrong', '&v=r1', `&v=${old}&v=${old}`]) {
            const response = await requestThumbnail(query + label);
            expect(response.headers.get('cache-control')).toBe(CHECKED_EACH_TIME);
            await response.arrayBuffer();
        }

        fs.writeFileSync(original, await solid(0x00ff00ff));
        expect(label()).not.toBe(old);
        const outdated = await requestThumbnail(`${query}&v=${old}`);
        expect(outdated.headers.get('cache-control')).toBe(CHECKED_EACH_TIME);
        expect(await pixel(outdated)).toBe(0x00ff00ff);
        const fresh = await requestThumbnail(`${query}&v=${label()}`);
        expect(fresh.headers.get('cache-control')).toBe(LONG_LIFETIME);
        expect(await pixel(fresh)).toBe(0x00ff00ff);
    });

    test('changes the label with the stored thumbnails and between accounts, not with settings they were not made with', async () => {
        usePng();
        fs.writeFileSync(path.join(directories.characters, 'Mara.png'), await solid(0xff0000ff));
        const label = (owner = directories) => thumbnailVersions(owner, 'avatar', ['Mara.png', 'missing.png']);
        const first = label();
        expect(Object.keys(first)).toEqual(['Mara.png']);
        expect(label()).toEqual(first);
        await (await requestThumbnail('type=avatar&file=Mara.png')).arrayBuffer();
        const desktop = label();
        expect(desktop).not.toEqual(first);
        await (await requestThumbnail('type=avatar&file=Mara.png&preset=mobile')).arrayBuffer();
        const both = label();
        expect(both).not.toEqual(desktop);
        setThumbnailMobileRuntimeSettings({ enabled: true, format: 'png', quality: 41 });
        setThumbnailDimensions({ ...originalThumbnailDimensions, avatar: [6, 8] });
        expect(label()).toEqual(both);
        setThumbnailMobileRuntimeSettings({ enabled: false, format: 'png', quality: 41 });
        expect(label()).not.toEqual(both);
        expect(label({ ...directories, root: '/other' })).not.toEqual(label());
    });

    describe.each(['', '&preset=mobile'])('a browser that keeps labelled pictures%s', preset => {
        const file = 'Mara.png';
        const query = `type=avatar&file=${file}${preset}`;
        const send = async (address, base = baseUrl) => {
            const response = await fetch(`${base}/thumbnail?${address}`);
            return { long: response.headers.get('cache-control') === LONG_LIFETIME, bytes: Buffer.from(await response.arrayBuffer()) };
        };
        // Keeps what it may keep, and never asks again for an address it holds, as a browser does.
        const openBrowser = () => {
            const kept = new Map();
            return async (base, versions = thumbnailVersions) => {
                const address = `${query}&v=${versions(directories, 'avatar', [file])[file]}`;
                if (kept.has(address)) return kept.get(address);
                const { long, bytes } = await send(address, base);
                if (long) kept.set(address, bytes);
                return bytes;
            };
        };
        const resize = (width, height) => {
            setThumbnailDimensions({ ...originalThumbnailDimensions, avatar: [width, height] });
            setThumbnailMobileDimensions({ ...originalMobileThumbnailDimensions, avatar: [width, height] });
        };
        const width = bytes => imageSize(bytes).width;

        beforeEach(async () => {
            usePng();
            resize(8, 12);
            fs.writeFileSync(path.join(directories.characters, file), await solid(0xff0000ff, 64));
        });

        test('shows thumbnails made after the settings changed and the cache was cleared later', async () => {
            const visit = openBrowser();
            for (let i = 0; i < 2; i++) expect(width(await visit())).toBe(8);

            resize(16, 24);
            // Saving alone keeps the existing thumbnails.
            for (let i = 0; i < 2; i++) expect(width(await visit())).toBe(8);

            invalidateThumbnail(directories, 'avatar', file);
            for (let i = 0; i < 3; i++) expect(width(await visit())).toBe(16);
        });

        test('shows the new thumbnails of an account whose cache another one did not clear', async () => {
            const first = directories;
            const second = Object.fromEntries(Object.entries(first).map(([key, folder]) => [key, folder.replace(tempRoot, path.join(tempRoot, 'second'))]));
            for (const folder of Object.values(second)) fs.mkdirSync(folder, { recursive: true });
            fs.copyFileSync(path.join(first.characters, file), path.join(second.characters, file));
            const visit = openBrowser();
            directories = second;
            for (let i = 0; i < 2; i++) expect(width(await visit())).toBe(8);

            resize(16, 24);
            invalidateThumbnail(first, 'avatar', file);
            for (let i = 0; i < 2; i++) expect(width(await visit())).toBe(8);

            invalidateThumbnail(second, 'avatar', file);
            for (let i = 0; i < 3; i++) expect(width(await visit())).toBe(16);
        });

        test('shows a regenerated thumbnail', async () => {
            const visit = openBrowser();
            for (let i = 0; i < 2; i++) await visit();
            resize(16, 24);
            for (let i = 0; i < 2; i++) expect(width(await visit())).toBe(8);
            invalidateThumbnail(directories, 'avatar', file);
            await generateThumbnail(directories, 'avatar', file, false, preset ? 'mobile' : 'desktop');
            for (let i = 0; i < 2; i++) expect(width(await visit())).toBe(16);
        });

        test('shows new thumbnails after a restart with an edited config', async () => {
            const visit = openBrowser();
            for (let i = 0; i < 2; i++) await visit();
            const variables = { SILLYTAVERN_THUMBNAILS_FORMAT: 'jpg', SILLYTAVERN_THUMBNAILS_MOBILE_FORMAT: 'jpg' };
            Object.assign(process.env, variables);
            let restarted;
            try {
                restarted = await import(`../src/endpoints/thumbnails.js?restarted=${preset}`);
            } finally {
                for (const name of Object.keys(variables)) delete process.env[name];
            }
            expect(restarted.getThumbnailRuntimeSettings().format).toBe('jpg');
            const app = express();
            app.use((request, _response, next) => {
                request.user = { profile: { handle: 'thumbnails-test-user' }, directories };
                next();
            });
            app.use('/thumbnail', restarted.router);
            const second = await new Promise(resolve => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
            try {
                const base = `http://127.0.0.1:${second.address().port}`;
                const isPng = bytes => bytes.subarray(1, 4).toString() === 'PNG';
                for (let i = 0; i < 2; i++) expect(isPng(await visit(base, restarted.thumbnailVersions))).toBe(true);
                restarted.invalidateThumbnail(directories, 'avatar', file);
                for (let i = 0; i < 3; i++) expect(isPng(await visit(base, restarted.thumbnailVersions))).toBe(false);
            } finally {
                await new Promise(resolve => second.close(resolve));
            }
        });
    });

    test('notices an original replaced by a file with an older date', async () => {
        usePng();
        const original = path.join(directories.characters, 'Mara.png');
        fs.writeFileSync(original, await solid(0xff0000ff));
        expect(await pixel(await requestThumbnail('type=avatar&file=Mara.png'))).toBe(0xff0000ff);

        const restored = path.join(tempRoot, 'restored.png');
        fs.writeFileSync(restored, await solid(0x00ff00ff));
        fs.utimesSync(restored, new Date(2020, 1, 1), new Date(2020, 1, 1));
        await new Promise(resolve => setTimeout(resolve, 20));
        fs.renameSync(restored, original);

        expect(await pixel(await requestThumbnail('type=avatar&file=Mara.png'))).toBe(0x00ff00ff);
    });

    test('does not keep a thumbnail of a picture replaced while it was being made', async () => {
        usePng();
        const original = path.join(directories.characters, 'Mara.png');
        fs.writeFileSync(original, await solid(0xff0000ff));
        const replacement = await solid(0x00ff00ff, 9);
        const label = thumbnailVersions(directories, 'avatar', ['Mara.png'])['Mara.png'];
        const read = fs.readFileSync;
        let replaced = false;
        jest.spyOn(fs, 'readFileSync').mockImplementation((file, ...rest) => {
            const bytes = read.call(fs, file, ...rest);
            if (file === original && !replaced) {
                replaced = true;
                fs.writeFileSync(original, replacement);
            }
            return bytes;
        });

        const response = await requestThumbnail(`type=avatar&file=Mara.png&v=${label}`);

        expect(replaced).toBe(true);
        expect(response.headers.get('cache-control')).toBe(CHECKED_EACH_TIME);
        expect(await pixel(response)).toBe(0x00ff00ff);
    });

    test('lists the current labels for a page that was left open', async () => {
        writeCharacter('Mara.png');
        fs.writeFileSync(path.join(directories.characters, 'notes.txt'), 'x');
        fs.writeFileSync(path.join(directories.avatars, 'me.png'), PNG_FIXTURE);
        writeBackground('room.png');

        const response = await fetch(`${baseUrl}/thumbnail/versions`, { method: 'POST' });

        expect(await response.json()).toEqual({
            avatar: { ...thumbnailVersions(directories, 'avatar', ['Mara.png']) },
            persona: { ...thumbnailVersions(directories, 'persona', ['me.png']) },
            bg: { ...thumbnailVersions(directories, 'bg', ['room.png']) },
        });
    });

    test('generateThumbnail refuses to resolve outside the originals folder', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});

        const result = await generateThumbnail(directories, 'avatar', '%2E%2E%2Fsecret.png');

        expect(result.path).toBeNull();
        expect(fs.readdirSync(directories.thumbnailsAvatar, { withFileTypes: true }).filter(entry => entry.isFile())).toEqual([]);
    });
});

describe('portrait lookup by written name', () => {
    const files = ['Miso (Female).png', 'ACTOR  Atlas Hughes.png', 'Alhaitham.png', 'Alhaitham1.png', 'Alex.png', 'Alex1.png', 'Alexander Smith.png', 'Akane  CEO.png', 'notes.txt', 'Seraphina'];

    test('prefers an exact file name', () => {
        expect(findPortraitFile(files, 'Alhaitham')).toBe('Alhaitham.png');
        expect(findPortraitFile(files, 'miso (female)')).toBe('Miso (Female).png');
    });

    test('maps a short name to the current character', () => {
        expect(findPortraitFile(files, 'Miso', 'Miso (Female)')).toBe('Miso (Female).png');
    });

    test('prefers the open character file when duplicate cards have the same display name', () => {
        expect(findPortraitFile(files, 'Alhaitham', 'Alhaitham', 'Alhaitham1.png')).toBe('Alhaitham1.png');
        expect(findPortraitFile(files, 'Alex', 'Alex', 'Alex1.png')).toBe('Alex1.png');
        expect(findPortraitFile(['Miso.png', 'Miso (Female).png'], 'Miso', 'Miso (Female)')).toBe('Miso (Female).png');
    });

    test('uses the open file even when its filename differs from the character name', () => {
        expect(findPortraitFile(['Miso.png', 'import-42.png'], 'Miso', 'Miso (Female)', 'import-42.png')).toBe('import-42.png');
    });

    test('keeps other portraits and ignores missing or unsafe avatar hints', () => {
        expect(findPortraitFile(files, 'Alex', 'Alhaitham', 'Alhaitham1.png')).toBe('Alex.png');
        for (const avatar of ['missing.png', '../Alhaitham1.png', 'notes.txt']) {
            expect(findPortraitFile(files, 'Alhaitham', 'Alhaitham', avatar)).toBe('Alhaitham.png');
        }
    });

    test('matches loosely without the current character', () => {
        expect(findPortraitFile(files, 'Miso')).toBe('Miso (Female).png');
        expect(findPortraitFile(files, 'Atlas Hughes')).toBe('ACTOR  Atlas Hughes.png');
        expect(findPortraitFile(files, 'Atlas')).toBe('ACTOR  Atlas Hughes.png');
    });

    test('refuses ambiguous or missing names', () => {
        expect(findPortraitFile(files, 'Smith Jones')).toBeNull();
        expect(findPortraitFile(files, 'Seraphina')).toBeNull();
        expect(findPortraitFile(files, 'notes')).toBeNull();
        expect(findPortraitFile(files, '  ')).toBeNull();
        expect(findPortraitFile(['Sam Lee.png', 'Sam Park.png'], 'Sam')).toBeNull();
    });

    test('binds the optional {{char}} name to the same card', () => {
        const cardFiles = ['The Songbird.png', 'Mira.png'];
        // The open file wins over a file named after the written name, as it does for Display names.
        expect(findPortraitFile(cardFiles, 'Mira', 'The Songbird', 'The Songbird.png', 'Mira')).toBe('The Songbird.png');
        // Without a usable avatar the portrait resolves by the written name alone, as an unbound one does.
        for (const avatar of ['missing.png', '../The Songbird.png', 'notes.txt']) {
            expect(findPortraitFile(cardFiles, 'Mira', 'The Songbird', avatar, 'Mira')).toBe('Mira.png');
            expect(findPortraitFile(['The Songbird.png'], 'Mira', 'The Songbird', avatar, 'Mira')).toBeNull();
        }
        // Partial and cased matches follow the Display name rules.
        expect(findPortraitFile(cardFiles, 'mira', 'The Songbird', 'The Songbird.png', ' Mira ')).toBe('The Songbird.png');
        expect(findPortraitFile(['Kris | The One Who Purrs.png'], 'Kris', 'Kris', 'Kris.png', 'Kris')).toBe('Kris | The One Who Purrs.png');
    });

    test('keeps the Display name ahead of the {{char}} name for duplicate cards', () => {
        const files3 = ['Mira.png', 'Mira2.png', 'The Songbird.png'];
        // The open card Mira (Mira2.png) and a card whose {{char}} is Mira: the open Display name wins.
        expect(findPortraitFile(files3, 'Mira', 'Mira', 'Mira2.png', 'Mira')).toBe('Mira2.png');
        // Without a usable avatar, the Display name candidate is tried before the {{char}} name.
        expect(findPortraitFile(['Mira (Open).png', 'Mira.png'], 'Mira', 'Mira (Open)', 'missing.png', 'Mira')).toBe('Mira (Open).png');
        expect(findPortraitFile(['Mira (Open).png', 'Mira.png'], 'Mira', 'Mira (Open)', 'missing.png', 'Songbird')).toBe('Mira (Open).png');
        expect(findPortraitFile(['Mira (Open).png', 'Mira.png'], 'Mira', 'The Songbird', 'missing.png', 'Mira')).toBe('Mira.png');
    });

    test('does not let the {{char}} name capture an unrelated portrait', () => {
        expect(findPortraitFile(files, 'Alex', 'Alhaitham', 'Alhaitham1.png', 'Akane CEO')).toBe('Alex.png');
        expect(findPortraitFile(files, 'Miso', 'Miso', 'Miso (Female)', ['Mira'])).toBe('Miso (Female).png');
    });

    test('serves a cast member only the solo card the browser chose', () => {
        const castFiles = ['Kaveh & Alhaitham.png', 'Kaveh.png', 'Alhaitham.png', 'Tighnari.png'];
        // An alias is not in any file name, so only the bound avatar can answer it.
        expect(findPortraitFile(castFiles, 'Haitham', 'Alhaitham', 'Alhaitham.png', '', true)).toBe('Alhaitham.png');
        expect(findPortraitFile(castFiles, 'Kaveh', 'Kaveh', 'Kaveh.png', '', true)).toBe('Kaveh.png');
        // Without the flag, 'Haitham' finds nothing and 'Kaveh' a loose match is still possible.
        expect(findPortraitFile(castFiles, 'Haitham', 'Alhaitham', 'Alhaitham.png')).toBeNull();
        // A deleted or unlinked solo card never falls back to the dual card's file or a whole-word stem.
        expect(findPortraitFile(['Kaveh & Alhaitham.png', 'Alhaitham.png'], 'Kaveh', 'Kaveh', 'Kaveh.png', '', true)).toBeNull();
        expect(findPortraitFile(['Kaveh & Alhaitham.png', 'Alhaitham.png'], 'Kaveh', 'Kaveh', '', '', true)).toBeNull();
        expect(findPortraitFile(['Kaveh & Alhaitham.png'], 'Kaveh', 'Kaveh')).toBe('Kaveh & Alhaitham.png');
        expect(findPortraitFile(castFiles, '  ', 'Kaveh', 'Kaveh.png', '', true)).toBeNull();
    });

    test('redirects the endpoint to the avatar thumbnail', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'portrait-'));
        fs.writeFileSync(path.join(root, 'Miso (Female).png'), PNG_FIXTURE);
        fs.writeFileSync(path.join(root, 'Miso.png'), PNG_FIXTURE);
        fs.writeFileSync(path.join(root, 'Miso1.png'), PNG_FIXTURE);
        fs.writeFileSync(path.join(root, 'The Songbird.png'), PNG_FIXTURE);
        const app = express();
        app.use((request, _response, next) => {
            request.user = { profile: { handle: 'portrait-test' }, directories: { characters: root } };
            next();
        });
        app.use('/thumbnail', publicRouter);
        const server = await new Promise(resolve => {
            const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
        });
        try {
            const base = `http://127.0.0.1:${server.address().port}/thumbnail/portrait`;
            const found = await nativeFetch(`${base}?name=Miso&char=${encodeURIComponent('Miso (Female)')}`, { redirect: 'manual' });
            expect(found.status).toBe(302);
            expect(found.headers.get('location')).toBe('/thumbnail?type=avatar&file=Miso+%28Female%29.png');
            const duplicate = await nativeFetch(`${base}?name=Miso&char=Miso&avatar=Miso1.png&preset=mobile`, { redirect: 'manual' });
            expect(duplicate.status).toBe(302);
            expect(duplicate.headers.get('location')).toBe('/thumbnail?type=avatar&file=Miso1.png&preset=mobile');
            // The optional {{char}} name binds a card whose Display name differs from the written name.
            const nicknamed = await nativeFetch(`${base}?name=Mira&char=${encodeURIComponent('The Songbird')}&nickname=Mira&avatar=${encodeURIComponent('The Songbird.png')}`, { redirect: 'manual' });
            expect(nicknamed.status).toBe(302);
            expect(nicknamed.headers.get('location')).toBe('/thumbnail?type=avatar&file=The+Songbird.png');
            // A {{char}} name that does not contain the written name never captures the portrait.
            const unrelated = await nativeFetch(`${base}?name=Miso&char=${encodeURIComponent('The Songbird')}&nickname=Mira&avatar=${encodeURIComponent('The Songbird.png')}`, { redirect: 'manual' });
            expect(unrelated.headers.get('location')).toBe('/thumbnail?type=avatar&file=Miso.png');
            // A repeated nickname arrives as an array and is ignored rather than read as one name.
            const repeated = await nativeFetch(`${base}?name=Mira&char=${encodeURIComponent('The Songbird')}&nickname=Mira&nickname=Lee&avatar=${encodeURIComponent('The Songbird.png')}`, { redirect: 'manual' });
            expect(repeated.status).toBe(404);
            // A cast member is served its chosen solo card, or nothing, never a loose match.
            const member = await nativeFetch(`${base}?name=Mira&char=${encodeURIComponent('The Songbird')}&avatar=${encodeURIComponent('The Songbird.png')}&cast=1`, { redirect: 'manual' });
            expect(member.headers.get('location')).toBe('/thumbnail?type=avatar&file=The+Songbird.png');
            expect((await nativeFetch(`${base}?name=Miso&char=Miso&avatar=Deleted.png&cast=1`, { redirect: 'manual' })).status).toBe(404);
            expect((await nativeFetch(`${base}?name=Miso&char=Miso&cast=1`, { redirect: 'manual' })).status).toBe(404);
            expect((await nativeFetch(`${base}?name=Nobody`, { redirect: 'manual' })).status).toBe(404);
            expect((await nativeFetch(base, { redirect: 'manual' })).status).toBe(400);
        } finally {
            await new Promise(resolve => server.close(resolve));
            fs.rmSync(root, { recursive: true, force: true });
        }
    });
});
