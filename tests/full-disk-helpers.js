import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const diskFull = () => Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });

export function temporaryDirectory(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-full-disk-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    return directory;
}

/** Writes at most `piece` bytes per call and `room` bytes in total, then fails the way a full disk does. */
export function withWriteLimits({ room = Infinity, piece = Infinity }, operation) {
    const original = fs.writeSync;
    let left = room;
    fs.writeSync = (descriptor, data, ...rest) => {
        const text = typeof data === 'string';
        const bytes = text ? Buffer.from(data, rest[1]) : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
        const offset = text ? 0 : rest[0] ?? 0;
        const length = text ? bytes.byteLength : rest[1] ?? bytes.byteLength - offset;
        const position = text ? rest[0] : rest[2];
        if (length > 0 && left === 0) throw diskFull();
        const written = original(descriptor, bytes, offset, Math.min(length, left, piece), position);
        left -= written;
        return written;
    };
    const restore = () => { fs.writeSync = original; };
    let result;
    try {
        result = operation();
    } catch (error) {
        restore();
        throw error;
    }
    if (typeof result?.then === 'function') return result.finally(restore);
    restore();
    return result;
}

export const withDiskRoom = (room, operation) => withWriteLimits({ room }, operation);

/** The same limits for files written through fs.promises. */
export async function withAsyncWriteLimits({ room = Infinity, piece = Infinity }, operation) {
    const original = fs.promises.open;
    let left = room;
    fs.promises.open = async (...args) => {
        const handle = await original(...args);
        const write = handle.write.bind(handle);
        handle.write = async (data, offset, length, position) => {
            if (length > 0 && left === 0) throw diskFull();
            const result = await write(data, offset, Math.min(length, left, piece), position);
            left -= result.bytesWritten;
            return result;
        };
        return handle;
    };
    try {
        return await operation();
    } finally {
        fs.promises.open = original;
    }
}
