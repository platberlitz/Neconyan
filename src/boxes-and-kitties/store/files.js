import fs from 'node:fs';
import path from 'node:path';

import { StoreError } from './paths.js';

export function fsyncDirectory(dir) {
    let fd;
    try {
        fd = fs.openSync(dir, 'r');
        fs.fsyncSync(fd);
    } catch {
        // Some platforms cannot fsync a directory; the rename is still atomic.
    } finally {
        if (fd !== undefined) {
            fs.closeSync(fd);
        }
    }
}

export function writeFileAtomic(file, text, { mode } = {}) {
    const dir = path.dirname(file);
    fs.mkdirSync(dir, { recursive: true });
    const temp = path.join(dir, `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`);
    const fd = fs.openSync(temp, 'w', mode ?? 0o644);
    try {
        fs.writeFileSync(fd, text);
        fs.fsyncSync(fd);
    } finally {
        fs.closeSync(fd);
    }
    try {
        fs.renameSync(temp, file);
    } catch (error) {
        fs.rmSync(temp, { force: true });
        throw error;
    }
    if (mode !== undefined) {
        fs.chmodSync(file, mode);
    }
    fsyncDirectory(dir);
}

export function writeJsonAtomic(file, value, options) {
    writeFileAtomic(file, `${JSON.stringify(value, null, 2)}\n`, options);
}

export function schemaMajor(schema) {
    const match = /^([a-z.-]+)\/(\d+)$/.exec(String(schema ?? ''));
    return match ? { name: match[1], major: Number(match[2]) } : null;
}

export function checkSchema(value, expected, file = '') {
    const want = schemaMajor(expected);
    const got = schemaMajor(value?.schema);
    if (!got || got.name !== want.name) {
        throw new StoreError(500, 'bad_schema', `Unexpected file format in ${path.basename(file) || 'a Boxes & Kitties file'}.`);
    }
    if (got.major !== want.major) {
        throw new StoreError(500, 'unsupported_schema', `${path.basename(file) || 'A Boxes & Kitties file'} comes from a newer version of Neconyan.`);
    }
    return value;
}

export function readJson(file, expectedSchema, { optional = false } = {}) {
    let text;
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch (error) {
        if (optional && error?.code === 'ENOENT') {
            return null;
        }
        if (error?.code === 'ENOENT') {
            throw new StoreError(404, 'not_found', 'That Boxes & Kitties file does not exist.');
        }
        throw error;
    }
    let value;
    try {
        value = JSON.parse(text);
    } catch {
        throw new StoreError(500, 'bad_json', `${path.basename(file)} is damaged.`);
    }
    return expectedSchema ? checkSchema(value, expectedSchema, file) : value;
}

export function exists(file) {
    try {
        fs.accessSync(file);
        return true;
    } catch {
        return false;
    }
}

export function listDirectories(dir) {
    try {
        return fs.readdirSync(dir, { withFileTypes: true })
            .filter(entry => entry.isDirectory())
            .map(entry => entry.name)
            .sort();
    } catch (error) {
        if (error?.code === 'ENOENT') {
            return [];
        }
        throw error;
    }
}

export function removePath(target) {
    fs.rmSync(target, { recursive: true, force: true });
}
