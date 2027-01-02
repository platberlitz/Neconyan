import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { Buffer } from 'node:buffer';
import crypto from 'node:crypto';

// The phone apps load this file before the server starts, so it only uses modules built into Node.

export function writeAllSync(fileDescriptor, data, position = 0) {
    let offset = 0;
    while (offset < data.byteLength) {
        const bytesWritten = fs.writeSync(fileDescriptor, data, offset, data.byteLength - offset, position + offset);
        if (bytesWritten === 0) {
            throw new Error('Could not finish writing the file.');
        }
        offset += bytesWritten;
    }
}

export function writeAllTextSync(fileDescriptor, text, encoding) {
    const bytesWritten = fs.writeSync(fileDescriptor, text, 0, encoding);
    // Text is only copied into a buffer when some of it is left to write, because a chat can be many megabytes.
    if (bytesWritten < Buffer.byteLength(text, encoding)) {
        writeAllSync(fileDescriptor, Buffer.from(text, encoding).subarray(bytesWritten), bytesWritten);
    }
}

function ignoreUnsupportedOwnership(error) {
    const isRoot = process.getuid?.() === 0;
    if (error?.code !== 'ENOSYS' && (isRoot || !['EINVAL', 'EPERM'].includes(error?.code))) {
        throw error;
    }
}

// Tests replace randomBytes and randomUUID with counters, so a name taken from either would shift the ids they record.
function temporaryPathFor(targetPath) {
    return path.join(path.dirname(targetPath), `.neconyan-write-${process.pid}.${Buffer.from(crypto.getRandomValues(new Uint8Array(8))).toString('hex')}.tmp`);
}

/**
 * @typedef {object} AtomicWriteOptions
 * @property {BufferEncoding} [encoding] Text encoding (default: utf8)
 * @property {number} [mode] Permissions (default: those of the file being replaced)
 * @property {boolean} [fsync] False skips waiting for the disk, so a power cut can lose the write (default: true)
 */

/**
 * Replaces a file through a temporary file in the same folder. The old file is only replaced once every
 * byte of the new one is on disk. A nearly full disk can accept part of a write without reporting an error,
 * and write-file-atomic does not check for that, so it would put a cut-off file in place of a good one.
 * Symbolic links stay in place and their target is updated. Permissions and owner carry over.
 * @param {string} filePath File to create or replace
 * @param {string|NodeJS.ArrayBufferView} data File contents
 * @param {string|AtomicWriteOptions} [options] Encoding or write options
 */
export function writeFileAtomicSync(filePath, data, options = {}) {
    const { encoding, mode: requestedMode, fsync = true } = typeof options === 'string' ? { encoding: options } : options ?? {};

    let targetPath = filePath;
    let targetStats;
    try {
        targetPath = fs.realpathSync(filePath);
        targetStats = fs.statSync(targetPath);
    } catch {
        // A new file has nothing to carry over.
    }
    const mode = requestedMode || targetStats?.mode;

    const tempFilePath = temporaryPathFor(targetPath);
    const tempDescriptor = fs.openSync(tempFilePath, 'wx', mode || 0o666);
    try {
        try {
            if (ArrayBuffer.isView(data)) {
                writeAllSync(tempDescriptor, data);
            } else {
                writeAllTextSync(tempDescriptor, String(data ?? ''), encoding || 'utf8');
            }
            if (fsync !== false) {
                fs.fsyncSync(tempDescriptor);
            }
        } finally {
            fs.closeSync(tempDescriptor);
        }
        if (targetStats && process.getuid) {
            try {
                fs.chownSync(tempFilePath, targetStats.uid, targetStats.gid);
            } catch (error) {
                ignoreUnsupportedOwnership(error);
            }
        }
        if (mode) {
            try {
                fs.chmodSync(tempFilePath, mode);
            } catch (error) {
                ignoreUnsupportedOwnership(error);
            }
        }
        fs.renameSync(tempFilePath, targetPath);
    } catch (error) {
        try {
            fs.unlinkSync(tempFilePath);
        } catch {
            // The write error is the one worth reporting.
        }
        throw error;
    }
}

async function replaceFile(filePath, data, options) {
    const { encoding, mode: requestedMode, fsync = true } = typeof options === 'string' ? { encoding: options } : options ?? {};
    const bytes = ArrayBuffer.isView(data) ? data : Buffer.from(String(data ?? ''), encoding || 'utf8');

    let targetPath = filePath;
    let targetStats;
    try {
        targetPath = await fs.promises.realpath(filePath);
        targetStats = await fs.promises.stat(targetPath);
    } catch {
        // A new file has nothing to carry over.
    }
    const mode = requestedMode || targetStats?.mode;

    const tempFilePath = temporaryPathFor(targetPath);
    const handle = await fs.promises.open(tempFilePath, 'wx', mode || 0o666);
    try {
        try {
            let offset = 0;
            while (offset < bytes.byteLength) {
                const { bytesWritten } = await handle.write(bytes, offset, bytes.byteLength - offset, offset);
                if (bytesWritten === 0) {
                    throw new Error('Could not finish writing the file.');
                }
                offset += bytesWritten;
            }
            if (fsync !== false) {
                await handle.sync();
            }
        } finally {
            await handle.close();
        }
        if (targetStats && process.getuid) {
            await fs.promises.chown(tempFilePath, targetStats.uid, targetStats.gid).catch(ignoreUnsupportedOwnership);
        }
        if (mode) {
            await fs.promises.chmod(tempFilePath, mode).catch(ignoreUnsupportedOwnership);
        }
        await fs.promises.rename(tempFilePath, targetPath);
    } catch (error) {
        // The write error is the one worth reporting.
        await fs.promises.unlink(tempFilePath).catch(() => {});
        throw error;
    }
}

/** @type {Map<string, Promise<void>>} */
const pendingWrites = new Map();

/**
 * The same as writeFileAtomicSync, without holding up other requests while the disk works.
 * Writes to one file run in the order they were asked for, so the last one is the one that stays.
 * @param {string} filePath File to create or replace
 * @param {string|NodeJS.ArrayBufferView} data File contents
 * @param {string|AtomicWriteOptions} [options] Encoding or write options
 * @returns {Promise<void>}
 */
export async function writeFileAtomic(filePath, data, options = {}) {
    const key = path.resolve(filePath);
    const previous = pendingWrites.get(key) ?? Promise.resolve();
    const write = previous.catch(() => {}).then(() => replaceFile(filePath, data, options));
    pendingWrites.set(key, write);
    try {
        await write;
    } finally {
        if (pendingWrites.get(key) === write) {
            pendingWrites.delete(key);
        }
    }
}
