import fs from 'node:fs';
import path from 'node:path';
import { readAccountSettingsFile } from '../account-settings-file.js';
import mime from 'mime-types';
import sanitize from 'sanitize-filename';
import { assertUntrackedRoleplayFiles, createRoleplayDirectory, readRoleplayFile,
    roleplayAccountBase, roleplayAccountStamp, roleplayError, roleplayHash, withRoleplayAccount } from '../roleplay-store.js';
import { tryWriteFileSync } from '../util.js';
import { assertNativeMediaTargetIdle } from './media-jobs.js';
import { expressionLabelFromFilename } from '../../public/scripts/extensions/expressions/expression-labels.js';
import { spriteFolderParts } from '../../public/scripts/extensions/expressions/sprite-folder.js';
import { uiText } from '../../public/scripts/ui-text.js';

export { spriteFolderParts };

const MAX_IMAGE_BYTES = 25 * 1024 * 1024;

/** Node file-system errors carry absolute server paths; keep those out of responses. */
export function publicErrorMessage(error) {
    if (error?.syscall || typeof error?.path === 'string') {
        console.error('Sprite request failed.', error);
        return 'The server could not complete this file operation.';
    }
    return error?.message;
}

function invalid(message) { throw roleplayError('SPRITE_INVALID', message, 409); }

function folderParts(name) {
    return spriteFolderParts(name) ?? invalid('The sprite folder name is invalid.');
}

function folderPath(directories, name) {
    return path.join(directories.characters, ...folderParts(name));
}

function spriteFilename(name) {
    if (typeof name !== 'string' || !name || name !== sanitize(name) || path.basename(name) !== name
        || !String(mime.lookup(name)).startsWith('image/') || /\.svgz?$/i.test(name)) invalid('The sprite filename is invalid.');
    return name;
}

function syncDirectory(filename) {
    const descriptor = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
    try { fs.fsyncSync(descriptor); } finally { fs.closeSync(descriptor); }
}

function withSprites(directories, name, create, operation, { mutate = false, account } = {}) {
    const base = roleplayAccountBase(directories);
    if (!base) invalid('This account needs its protected media store.');
    const folder = folderPath(directories, name);
    return withRoleplayAccount(base, account ?? roleplayAccountStamp(base), lease => {
        if (mutate) assertNativeMediaTargetIdle(lease, { kind: 'sprites', id: folderParts(name).join('/') });
        // The protected reader also checks every physical parent when this probe is absent.
        readRoleplayFile(path.join(folder, '.sprite-path-check'), 1, { allowMissingParent: true });
        if (create) createRoleplayDirectory(folder, directories.root);
        else if (!fs.existsSync(folder)) return operation(lease, folder, []);
        const files = fs.readdirSync(folder).filter(file => String(mime.lookup(file)).startsWith('image/'));
        const paths = files.map(file => path.join(folder, spriteFilename(file)));
        assertUntrackedRoleplayFiles(lease, paths);
        for (const filename of paths) readRoleplayFile(filename, MAX_IMAGE_BYTES);
        return operation(lease, folder, files);
    });
}

/** Synchronous cooperating HTTP/import writers share the native sprite account lock. */
export function saveSpriteFiles(directories, name, sprites, { overwrite = true, beforePublish, account } = {}) {
    if (!Array.isArray(sprites) || !sprites.length || sprites.length > 256) invalid('The sprite files are invalid.');
    const names = new Set();
    for (const item of sprites) {
        spriteFilename(item?.filename);
        const stem = path.parse(item.filename).name;
        if (names.has(stem) || !Buffer.isBuffer(item.bytes) || !item.bytes.length || item.bytes.length > MAX_IMAGE_BYTES) {
            invalid('The sprite file data or selection is invalid.');
        }
        names.add(stem);
    }
    return withSprites(directories, name, true, (lease, folder, files) => {
        let count = 0;
        for (const { filename, bytes } of sprites) {
            const old = files.filter(file => path.parse(file).name === path.parse(filename).name);
            if (!overwrite && old.length) continue;
            const target = path.join(folder, filename);
            assertUntrackedRoleplayFiles(lease, [target]);
            const previous = readRoleplayFile(target, MAX_IMAGE_BYTES);
            const validate = () => {
                const current = readRoleplayFile(target, MAX_IMAGE_BYTES);
                if (roleplayHash(current ? { rawHash: current.rawHash, physical: current.physical } : null)
                    !== roleplayHash(previous ? { rawHash: previous.rawHash, physical: previous.physical } : null)) invalid('The sprite changed before publication.');
            };
            beforePublish?.();
            tryWriteFileSync(target, bytes, { mode: 0o600 }, previous ? {
                replaceFileOnly: true, expectedFileIdentity: { dev: BigInt(previous.physical.dev), ino: BigInt(previous.physical.ino) },
                validateBeforeReplace: validate,
            } : { expectedFileAbsent: true, durable: true, preserveOnCreateError: true });
            const stored = readRoleplayFile(target, MAX_IMAGE_BYTES, { flush: true });
            if (!stored?.bytes.equals(bytes)) invalid('The replacement sprite could not be confirmed.');
            // The prior format is retained until the replacement is completely and durably written.
            for (const file of old) {
                if (file !== filename) fs.unlinkSync(path.join(folder, file));
            }
            syncDirectory(folder);
            count++;
        }
        return count;
    }, { mutate: true, account });
}

export function deleteSpriteFiles(directories, name, spriteName) {
    if (typeof spriteName !== 'string' || !spriteName || spriteName !== sanitize(spriteName)) invalid('The sprite name is invalid.');
    return withSprites(directories, name, false, (_lease, folder, files) => {
        const matches = files.filter(file => path.parse(file).name === spriteName);
        for (const file of matches) fs.unlinkSync(path.join(folder, file));
        if (matches.length) syncDirectory(folder);
        return matches.length;
    }, { mutate: true });
}

function customLabels(directories) {
    const settings = readAccountSettingsFile(directories);
    return settings ? JSON.parse(settings.bytes.toString('utf8')).extension_settings?.expressions?.custom ?? [] : [];
}

/** What is stored now, so a waiting drawing can tell whether its target changed. */
export function spriteFileStates(directories, name) {
    return withSprites(directories, name, false, (_lease, folder, files) => {
        const labels = customLabels(directories);
        return files.map(filename => {
            const { size, mtimeMs } = fs.statSync(path.join(folder, filename));
            return { filename, stem: path.parse(filename).name, label: expressionLabelFromFilename(filename, labels), size, mtimeMs };
        });
    });
}

export function readSpriteFile(directories, name, filename) {
    return withSprites(directories, name, false, (_lease, folder, files) => files.includes(filename)
        ? readRoleplayFile(path.join(folder, filename), MAX_IMAGE_BYTES)?.bytes ?? null : null);
}

export function listSpriteFiles(directories, name) {
    return withSprites(directories, name, false, (_lease, folder, files) => {
        const labels = customLabels(directories);
        return files.map(file => {
            const mtime = fs.statSync(path.join(folder, file)).mtimeMs;
            return { label: expressionLabelFromFilename(file, labels),
                path: `/characters/${folderParts(name).map(encodeURIComponent).join('/')}/${encodeURIComponent(file)}?t=${mtime}` };
        });
    });
}

/** Take one account-locked snapshot, preserving the original filenames and bytes. */
export function exportSpriteFiles(directories, name) {
    return withSprites(directories, name, false, (_lease, folder, files) => {
        let bytes = 0;
        return files.sort().map(filename => {
            const stored = readRoleplayFile(path.join(folder, filename), MAX_IMAGE_BYTES);
            bytes += stored.bytes.length;
            if (bytes > 256 * 1024 * 1024) throw roleplayError('SPRITE_EXPORT_TOO_LARGE', uiText('This sprite pack is too large to export.'), 413);
            return { filename, bytes: stored.bytes };
        });
    });
}
