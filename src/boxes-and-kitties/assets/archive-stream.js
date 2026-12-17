// Shared streamed download and verified unpack for Boxes & Kitties optional packs.
//
// Art and audio packs both arrive as flat stored zips from the pinned GitHub release.
// Archives stream to a `.part` file while being hashed, so a 14 MB music pack never sits
// in memory, and a paused download can resume with an HTTP Range request.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import yauzl from 'yauzl';

import { safeFetchFollowRedirects } from '../../safe-http.js';
import { StoreError } from '../store/paths.js';

export const ALLOWED_DOWNLOAD_HOSTS = Object.freeze([
    'github.com',
    'objects.githubusercontent.com',
    'release-assets.githubusercontent.com',
]);
export const ARCHIVE_MAX_BYTES = 16 * 1024 * 1024;
export const DOWNLOAD_IDLE_TIMEOUT_MS = 60_000;

export function sha256Hex(buffer) {
    return crypto.createHash('sha256').update(buffer).digest('hex');
}

export function isAllowedPackHost(hostname) {
    const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
    return ALLOWED_DOWNLOAD_HOSTS.includes(host);
}

export function parseTestBaseUrl(raw) {
    if (!raw || typeof raw !== 'string') return null;
    let parsed;
    try {
        parsed = new URL(raw);
    } catch {
        return null;
    }
    if (parsed.protocol !== 'http:') return null;
    const host = parsed.hostname.toLowerCase();
    if (host !== '127.0.0.1' && host !== 'localhost') return null;
    return parsed;
}

/**
 * Picks the URL a pack downloads from. Production always uses the pinned release URL;
 * tests may point at a loopback fixture server.
 */
export function resolvePackTarget(pack, { baseUrl = null, allowLocalhost = false, codePrefix = 'pack', label = 'pack' } = {}) {
    if (!baseUrl) {
        return { url: pack.url, allowLocalhost: false, allowedHost: null };
    }
    let targetUrl;
    try {
        const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
        targetUrl = new URL(pack.archive, base);
    } catch {
        throw new StoreError(400, `${codePrefix}_bad_url`, `The ${label} download URL is invalid.`);
    }
    const host = targetUrl.hostname.toLowerCase();
    const isLoopback = host === '127.0.0.1' || host === 'localhost';
    if (!isAllowedPackHost(host) && !(allowLocalhost && isLoopback)) {
        throw new StoreError(403, `${codePrefix}_host_disallowed`, `Download host "${host}" is not allowed for Boxes & Kitties ${label}s.`);
    }
    return {
        url: targetUrl.href,
        allowLocalhost: allowLocalhost && isLoopback,
        allowedHost: allowLocalhost && isLoopback ? host : null,
    };
}

function mapFetchError(error, codePrefix, label) {
    if (error instanceof StoreError) return error;
    const message = String(error?.message || `The ${label} download failed.`);
    if (error?.name === 'AbortError' || error?.code === 'ABORT_ERR') {
        const aborted = new StoreError(499, 'download_aborted', 'The download was stopped.');
        aborted.aborted = true;
        return aborted;
    }
    if (/not allowed|private|loopback|hostname|IP literal|standard port|http or https/i.test(message)) {
        return new StoreError(403, `${codePrefix}_host_disallowed`, message);
    }
    if (error?.code === 'SAFE_HTTP_TOO_LARGE' || /exceeds (?:maximum size|byte limit)/i.test(message)) {
        return new StoreError(422, `${codePrefix}_size_mismatch`, message);
    }
    return new StoreError(502, `${codePrefix}_download_failed`, message);
}

async function hashExistingPart(partPath, hash, limit) {
    let size = 0;
    try {
        size = (await fs.promises.stat(partPath)).size;
    } catch {
        return 0;
    }
    if (size <= 0 || size > limit) {
        await fs.promises.rm(partPath, { force: true });
        return 0;
    }
    await new Promise((resolve, reject) => {
        fs.createReadStream(partPath)
            .on('data', chunk => hash.update(chunk))
            .on('error', reject)
            .on('end', resolve);
    });
    return size;
}

function writeChunk(stream, chunk) {
    return new Promise((resolve, reject) => {
        stream.write(chunk, error => (error ? reject(error) : resolve()));
    });
}

function closeStream(stream) {
    return new Promise((resolve) => {
        if (stream.closed || stream.destroyed) {
            resolve();
            return;
        }
        stream.end(() => resolve());
    });
}

/**
 * Streams one archive to `partPath`, hashing as it goes.
 * With `resume`, an existing part is re-hashed and the rest is requested with `Range`;
 * a server that answers 200 instead of 206 restarts the file from byte 0.
 *
 * @returns {Promise<{ bytes: number, sha256: string, resumedFrom: number }>}
 */
export async function streamArchiveToFile(target, {
    partPath,
    expectedBytes,
    expectedSha256,
    resume = false,
    signal = null,
    fetchImpl = null,
    lookupAddresses = null,
    userAgent = 'Neconyan-BoxesAndKitties',
    idleTimeoutMs = DOWNLOAD_IDLE_TIMEOUT_MS,
    onProgress = null,
    codePrefix = 'pack',
    label = 'pack',
} = {}) {
    if (!Number.isInteger(expectedBytes) || expectedBytes <= 0 || expectedBytes > ARCHIVE_MAX_BYTES) {
        throw new StoreError(422, `${codePrefix}_size_mismatch`, `The ${label} has no valid size in the manifest.`);
    }
    await fs.promises.mkdir(path.dirname(partPath), { recursive: true });
    let hash = crypto.createHash('sha256');
    let offset = resume ? await hashExistingPart(partPath, hash, expectedBytes) : 0;
    if (!resume) await fs.promises.rm(partPath, { force: true });

    const controller = new AbortController();
    let idleTimer = null;
    let timedOut = false;
    const armIdle = () => {
        clearTimeout(idleTimer);
        if (idleTimeoutMs > 0) {
            idleTimer = setTimeout(() => {
                timedOut = true;
                controller.abort();
            }, idleTimeoutMs);
        }
    };
    const onOuterAbort = () => controller.abort();
    if (signal) {
        if (signal.aborted) controller.abort();
        else signal.addEventListener('abort', onOuterAbort, { once: true });
    }

    let output = null;
    try {
        if (offset >= expectedBytes) {
            const digest = hash.digest('hex');
            if (digest === expectedSha256) return { bytes: offset, sha256: digest, resumedFrom: offset };
            await fs.promises.rm(partPath, { force: true });
            hash = crypto.createHash('sha256');
            offset = 0;
        }
        armIdle();
        const headers = {
            Accept: 'application/octet-stream, application/zip',
            'User-Agent': userAgent,
        };
        if (offset > 0) headers.Range = `bytes=${offset}-`;
        let response;
        try {
            response = await safeFetchFollowRedirects(target.url, {
                method: 'GET',
                headers,
                maxRedirects: 5,
                maxBytes: expectedBytes,
                timeoutMs: 0,
                signal: controller.signal,
                allowPrivate: target.allowLocalhost,
                disallowIpLiterals: !target.allowLocalhost,
                standardPortsOnly: !target.allowLocalhost,
                isAllowedHost: (hostname) => {
                    if (isAllowedPackHost(hostname)) return true;
                    return Boolean(target.allowedHost && String(hostname || '').toLowerCase() === target.allowedHost);
                },
                ...(lookupAddresses ? { lookupAddresses } : {}),
                ...(fetchImpl ? { fetchImpl } : {}),
            });
        } catch (error) {
            throw mapFetchError(error, codePrefix, label);
        }
        if (offset > 0 && response.status === 416) {
            response.body?.destroy?.();
            await fs.promises.rm(partPath, { force: true });
            clearTimeout(idleTimer);
            return streamArchiveToFile(target, { partPath, expectedBytes, expectedSha256, resume: false, signal, fetchImpl, lookupAddresses, userAgent, idleTimeoutMs, onProgress, codePrefix, label });
        }
        if (response.status < 200 || response.status >= 300) {
            response.body?.destroy?.();
            throw new StoreError(502, `${codePrefix}_download_failed`, `The ${label} server responded with HTTP ${response.status}.`);
        }
        const resumedFrom = response.status === 206 ? offset : 0;
        if (response.status !== 206 && offset > 0) {
            hash = crypto.createHash('sha256');
            offset = 0;
        }
        output = fs.createWriteStream(partPath, { flags: offset > 0 ? 'a' : 'w' });
        let bytes = offset;
        onProgress?.(bytes);
        try {
            for await (const chunk of response.body) {
                armIdle();
                bytes += chunk.length;
                if (bytes > expectedBytes) {
                    throw new StoreError(422, `${codePrefix}_size_mismatch`, `The ${label} is larger than the manifest says.`);
                }
                hash.update(chunk);
                await writeChunk(output, chunk);
                onProgress?.(bytes);
            }
        } catch (error) {
            throw mapFetchError(error, codePrefix, label);
        }
        await closeStream(output);
        output = null;
        if (bytes !== expectedBytes) {
            await fs.promises.rm(partPath, { force: true });
            throw new StoreError(422, `${codePrefix}_size_mismatch`, `Downloaded archive size (${bytes} B) does not match the manifest (${expectedBytes} B).`);
        }
        const digest = hash.digest('hex');
        if (digest !== expectedSha256) {
            await fs.promises.rm(partPath, { force: true });
            throw new StoreError(422, `${codePrefix}_checksum_mismatch`, `The downloaded ${label} failed SHA-256 verification.`);
        }
        return { bytes, sha256: digest, resumedFrom };
    } catch (error) {
        if (timedOut && !signal?.aborted && (!(error instanceof StoreError) || error.code === 'download_aborted')) {
            throw new StoreError(504, `${codePrefix}_download_failed`, 'The download stalled for too long.');
        }
        throw error;
    } finally {
        clearTimeout(idleTimer);
        signal?.removeEventListener?.('abort', onOuterAbort);
        if (output) await closeStream(output);
    }
}

function readZipEntryBuffer(zipfile, entry, maxBytes, codePrefix) {
    return new Promise((resolve, reject) => {
        zipfile.openReadStream(entry, (openError, stream) => {
            if (openError) {
                reject(openError);
                return;
            }
            const chunks = [];
            let total = 0;
            let settled = false;
            const fail = (error) => {
                if (settled) return;
                settled = true;
                stream.destroy();
                reject(error);
            };
            stream.on('data', (chunk) => {
                total += chunk.length;
                if (total > maxBytes) {
                    fail(new StoreError(422, `${codePrefix}_archive_unsafe`, `Entry "${entry.fileName}" exceeds declared size.`));
                    return;
                }
                chunks.push(chunk);
            });
            stream.on('error', fail);
            stream.on('end', () => {
                if (settled) return;
                settled = true;
                resolve(Buffer.concat(chunks, total));
            });
        });
    });
}

export function isSafeEntryName(name, pattern) {
    if (typeof name !== 'string' || !name) return false;
    if (name.includes('\0') || name.includes('/') || name.includes('\\') || name.includes('..')) return false;
    if (path.isAbsolute(name)) return false;
    return typeof pattern === 'function' ? Boolean(pattern(name)) : pattern.test(name);
}

function openZip(source, callback) {
    const options = { lazyEntries: true, decodeStrings: true, validateEntrySizes: true };
    if (Buffer.isBuffer(source)) yauzl.fromBuffer(source, options, callback);
    else yauzl.open(source, options, callback);
}

/**
 * Unpacks a flat zip (a Buffer or a file path) into `stageDir`, accepting only the files
 * the pinned manifest lists, each with its exact size and SHA-256.
 */
export async function extractVerifiedZip(source, { files, namePattern, contentCheck = null, codePrefix = 'pack', label = 'pack' }, stageDir) {
    const expected = new Map(files.map(file => [file.file, file]));
    const seen = new Set();
    await fs.promises.mkdir(stageDir, { recursive: true });

    await new Promise((resolve, reject) => {
        openZip(source, (openErr, zipfile) => {
            if (openErr || !zipfile) {
                reject(new StoreError(422, `${codePrefix}_archive_invalid`, openErr?.message || `The ${label} archive could not be opened.`));
                return;
            }
            let settled = false;
            const fail = (error) => {
                if (settled) return;
                settled = true;
                try {
                    zipfile.close();
                } catch {
                    // ignore close errors
                }
                reject(error);
            };

            zipfile.on('error', (error) => {
                const msg = String(error?.message || `The ${label} archive is damaged.`);
                const code = /relative path|absolute path|path/i.test(msg) ? `${codePrefix}_archive_unsafe` : `${codePrefix}_archive_invalid`;
                fail(new StoreError(422, code, msg));
            });

            zipfile.on('entry', (entry) => {
                if (settled) return;
                const fileName = entry.fileName;
                if (fileName.endsWith('/')) {
                    fail(new StoreError(422, `${codePrefix}_archive_unsafe`, `Directory entry "${fileName}" is not allowed in ${label}s.`));
                    return;
                }
                if (!isSafeEntryName(fileName, namePattern)) {
                    fail(new StoreError(422, `${codePrefix}_archive_unsafe`, `Unsafe file name "${fileName}" rejected.`));
                    return;
                }
                const unixMode = (entry.externalFileAttributes >>> 16) & 0o170000;
                if (unixMode === 0o120000) {
                    fail(new StoreError(422, `${codePrefix}_archive_unsafe`, `Symbolic link "${fileName}" rejected.`));
                    return;
                }
                const spec = expected.get(fileName);
                if (!spec) {
                    fail(new StoreError(422, `${codePrefix}_archive_unsafe`, `Unexpected file "${fileName}" is not in the pinned manifest.`));
                    return;
                }
                if (seen.has(fileName)) {
                    fail(new StoreError(422, `${codePrefix}_archive_unsafe`, `Duplicate entry "${fileName}" rejected.`));
                    return;
                }

                readZipEntryBuffer(zipfile, entry, spec.bytes, codePrefix)
                    .then(async (content) => {
                        if (content.length !== spec.bytes) {
                            throw new StoreError(422, `${codePrefix}_checksum_mismatch`, `File "${fileName}" size does not match the manifest.`);
                        }
                        if (sha256Hex(content) !== spec.sha256) {
                            throw new StoreError(422, `${codePrefix}_checksum_mismatch`, `File "${fileName}" checksum does not match the manifest.`);
                        }
                        if (contentCheck && !contentCheck(content, fileName)) {
                            throw new StoreError(422, `${codePrefix}_archive_unsafe`, `File "${fileName}" is not the expected file type.`);
                        }
                        const dest = path.join(stageDir, fileName);
                        if (path.dirname(dest) !== stageDir) {
                            throw new StoreError(422, `${codePrefix}_archive_unsafe`, `Resolved path for "${fileName}" escaped staging folder.`);
                        }
                        await fs.promises.writeFile(dest, content);
                        seen.add(fileName);
                        zipfile.readEntry();
                    })
                    .catch(fail);
            });

            zipfile.on('end', () => {
                if (settled) return;
                if (seen.size !== expected.size) {
                    fail(new StoreError(422, `${codePrefix}_archive_incomplete`, `The ${label} is missing ${expected.size - seen.size} expected file(s).`));
                    return;
                }
                settled = true;
                try {
                    zipfile.close();
                } catch {
                    // already closed
                }
                resolve();
            });

            zipfile.readEntry();
        });
    });
}

export async function swapDirectoryAtomic(stageDir, finalDir) {
    const parent = path.dirname(finalDir);
    const backupDir = path.join(parent, `.old-${path.basename(finalDir)}-${crypto.randomUUID()}`);
    let movedExisting = false;
    try {
        if (fs.existsSync(finalDir)) {
            await fs.promises.rename(finalDir, backupDir);
            movedExisting = true;
        }
        await fs.promises.rename(stageDir, finalDir);
        if (movedExisting) {
            await fs.promises.rm(backupDir, { recursive: true, force: true }).catch(() => {});
        }
    } catch (error) {
        if (movedExisting && !fs.existsSync(finalDir) && fs.existsSync(backupDir)) {
            await fs.promises.rename(backupDir, finalDir).catch(() => {});
        }
        throw error;
    }
}

/**
 * Unpacks a verified archive into `<rootDir>/.tmp-<id>-<uuid>`, writes the receipt, then
 * swaps it into `<rootDir>/<id>` in one rename.
 */
export async function installVerifiedArchive(source, { rootDir, packId, files, namePattern, contentCheck, codePrefix, label, receipt }) {
    const finalDir = path.join(rootDir, packId);
    const stageDir = path.join(rootDir, `.tmp-${packId}-${crypto.randomUUID()}`);
    await fs.promises.mkdir(rootDir, { recursive: true });
    try {
        await extractVerifiedZip(source, { files, namePattern, contentCheck, codePrefix, label }, stageDir);
        await fs.promises.writeFile(path.join(stageDir, '.pack.json'), JSON.stringify(receipt, null, 2) + '\n', 'utf8');
        await swapDirectoryAtomic(stageDir, finalDir);
    } catch (error) {
        await fs.promises.rm(stageDir, { recursive: true, force: true }).catch(() => {});
        throw error;
    }
}

/** Removes `.tmp-*` and `.old-*` folders and stale `.part` files older than `maxAgeMs`. */
export async function sweepStaleFiles(dir, maxAgeMs = 24 * 60 * 60 * 1000, now = Date.now()) {
    let entries = [];
    try {
        entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
        return 0;
    }
    let removed = 0;
    for (const entry of entries) {
        if (!/^\.(?:tmp|old)-/.test(entry.name) && !entry.name.endsWith('.part')) continue;
        const full = path.join(dir, entry.name);
        try {
            const stat = await fs.promises.stat(full);
            if (now - stat.mtimeMs < maxAgeMs) continue;
            await fs.promises.rm(full, { recursive: true, force: true });
            removed += 1;
        } catch {
            // already gone
        }
    }
    return removed;
}
