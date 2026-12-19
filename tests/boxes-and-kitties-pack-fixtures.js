// Shared fixtures for the optional pack tests: stored ZIPs, tiny MP3 and WebP files and a loopback
// HTTP server that honours Range requests and can be slowed, held or told to fail.
import crypto from 'node:crypto';
import http from 'node:http';

export function sha256(buffer) {
    return crypto.createHash('sha256').update(buffer).digest('hex');
}

export function crc32(buffer) {
    let crc = 0xffffffff;
    for (let i = 0; i < buffer.length; i++) {
        crc ^= buffer[i];
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

/** A stored (method 0) ZIP that yauzl's strict parser accepts. */
export function buildStoredZip(entries) {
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
        local.writeUInt32LE(checksum, 14);
        local.writeUInt32LE(data.length, 18);
        local.writeUInt32LE(data.length, 22);
        local.writeUInt16LE(nameBuf.length, 26);
        locals.push(local, nameBuf, data);
        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(0x0314, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt32LE(checksum, 16);
        central.writeUInt32LE(data.length, 20);
        central.writeUInt32LE(data.length, 24);
        central.writeUInt16LE(nameBuf.length, 28);
        central.writeUInt32LE(externalAttr >>> 0, 38);
        central.writeUInt32LE(offset, 42);
        centrals.push(central, nameBuf);
        offset += local.length + nameBuf.length + data.length;
    }
    const centralBuf = Buffer.concat(centrals);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(centralBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, centralBuf, eocd]);
}

/** A few bytes that pass the MP3 sniff (ID3 header) and differ per seed. */
export function makeMp3Bytes(seed = 0, size = 64) {
    const header = Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
    const body = Buffer.alloc(Math.max(0, size - header.length));
    for (let i = 0; i < body.length; i++) body[i] = (seed * 31 + i * 7) & 0xff;
    return Buffer.concat([header, body]);
}

/**
 * Fixture files for an audio chapter: MP3-sniffable bytes for tracks, a JSON object for
 * CREDITS.json and plain text for LICENSE.txt. `size` may be a number or `index => number`.
 */
export function audioChapterFiles(chapter, seedBase = 1, size = index => 48 + index) {
    return chapter.files.map((entry, index) => {
        let data;
        if (entry.file === 'CREDITS.json') data = Buffer.from(`${JSON.stringify({ chapter: chapter.id, seed: seedBase })}\n`);
        else if (entry.file === 'LICENSE.txt') data = Buffer.from(`Fixture licence text ${seedBase}\n`);
        else data = makeMp3Bytes(seedBase + index, typeof size === 'function' ? size(index) : size);
        return { file: entry.file, id: entry.id, data };
    });
}

/** The first real track entry of a chapter (skipping CREDITS.json and LICENSE.txt). */
export function firstTrackIndex(chapter) {
    return chapter.files.findIndex(entry => entry.file.endsWith('.mp3'));
}

/** A 1x1 lossless WebP, padded so each seed has its own size and hash. */
export function makeWebpBytes(seed = 0) {
    const buf = Buffer.from([
        0x52, 0x49, 0x46, 0x46, 0x1a, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
        0x56, 0x50, 0x38, 0x4c, 0x0d, 0x00, 0x00, 0x00, 0x2f, 0x00, 0x00, 0x00, 0x00,
        0x07, 0x10, 0x11, 0x11, 0x88, 0x88, 0xfe, 0x07, 0x00,
    ]);
    return Buffer.concat([buf, Buffer.alloc((seed % 7) + 1, seed & 0xff)]);
}

/**
 * Builds a chapter override (archive, bytes, sha256, files) plus the ZIP for a manifest chapter.
 * `fileList` is [{ file, id?, data }].
 */
export function buildPackFixture(baseChapter, fileList, { tamperSha = false } = {}) {
    const files = fileList.map(entry => ({ file: entry.file, id: entry.id, bytes: entry.data.length, sha256: sha256(entry.data) }));
    const zip = buildStoredZip(fileList.map(entry => ({ name: entry.name ?? entry.file, data: entry.data, unixMode: entry.unixMode })));
    return {
        zip,
        spec: {
            archive: baseChapter.archive,
            bytes: zip.length,
            sha256: tamperSha ? '0'.repeat(64) : sha256(zip),
            fileCount: files.length,
            assetCount: baseChapter.assetCount,
            files,
        },
    };
}

function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Loopback archive server. `routes` maps a URL path to a Buffer. Per-path behaviour is set with
 * `server.behave(path, { status, slowChunk, slowDelayMs, holdAfter })`.
 */
export async function startPackServer(routes = new Map()) {
    const requests = [];
    const behaviours = new Map();
    const sockets = new Set();
    const server = http.createServer(async (req, res) => {
        const url = new URL(req.url, 'http://127.0.0.1');
        requests.push({ path: url.pathname, range: req.headers.range ?? null, userAgent: req.headers['user-agent'] ?? '' });
        const body = routes.get(url.pathname);
        const behaviour = behaviours.get(url.pathname) ?? {};
        if (behaviour.status) {
            res.writeHead(behaviour.status, { 'Content-Type': 'text/plain' });
            res.end('fixture failure');
            return;
        }
        if (!body) {
            res.writeHead(404, { 'Content-Type': 'text/plain' });
            res.end('missing');
            return;
        }
        let start = 0;
        let status = 200;
        const headers = { 'Content-Type': 'application/zip', 'Accept-Ranges': 'bytes' };
        const match = /^bytes=(\d+)-$/.exec(String(req.headers.range ?? ''));
        if (match && !behaviour.ignoreRange) {
            start = Number(match[1]);
            if (start >= body.length) {
                res.writeHead(416, { 'Content-Range': `bytes */${body.length}` });
                res.end();
                return;
            }
            status = 206;
            headers['Content-Range'] = `bytes ${start}-${body.length - 1}/${body.length}`;
        }
        const slice = body.subarray(start);
        headers['Content-Length'] = String(slice.length);
        res.writeHead(status, headers);
        if (!behaviour.slowChunk) {
            res.end(slice);
            return;
        }
        for (let offset = 0; offset < slice.length; offset += behaviour.slowChunk) {
            if (res.destroyed || req.destroyed) return;
            res.write(slice.subarray(offset, offset + behaviour.slowChunk));
            await delay(behaviour.slowDelayMs ?? 20);
        }
        res.end();
    });
    server.on('connection', socket => {
        sockets.add(socket);
        socket.on('close', () => sockets.delete(socket));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    return {
        baseUrl: `http://127.0.0.1:${port}`,
        requests,
        routes,
        behave(pathname, behaviour) {
            if (behaviour) behaviours.set(pathname, behaviour);
            else behaviours.delete(pathname);
        },
        close() {
            for (const socket of sockets) socket.destroy();
            return new Promise(resolve => server.close(resolve));
        },
    };
}

/** JSON request against a local express app (node:http keeps it independent of fetch). */
export function httpRequest(baseUrl, method, urlPath, body, headers = {}) {
    return new Promise((resolve, reject) => {
        const url = new URL(urlPath, baseUrl);
        const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
        const req = http.request(url, {
            method,
            headers: {
                ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}),
                ...headers,
            },
        }, res => {
            const chunks = [];
            res.on('data', chunk => chunks.push(chunk));
            res.on('end', () => {
                const raw = Buffer.concat(chunks);
                let json = null;
                if (String(res.headers['content-type'] || '').includes('application/json')) {
                    try { json = JSON.parse(raw.toString('utf8')); } catch { json = null; }
                }
                resolve({ status: res.statusCode, headers: res.headers, body: json, raw });
            });
        });
        req.on('error', reject);
        if (payload) req.write(payload);
        req.end();
    });
}

/** The Boxes & Kitties router behind a signed-in fake account, on a loopback port. */
export async function startApiServer(router, userRoot) {
    const { default: express } = await import('express');
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        req.user = { profile: { handle: 'default-user' }, directories: { root: userRoot } };
        next();
    });
    app.use('/api/boxes-and-kitties', router);
    const server = http.createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    return {
        baseUrl: `http://127.0.0.1:${server.address().port}`,
        close() {
            server.closeAllConnections?.();
            return new Promise(resolve => server.close(resolve));
        },
    };
}
