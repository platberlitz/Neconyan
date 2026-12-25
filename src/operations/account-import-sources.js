import { MANAGED_IMAGE_MARKER, assertManagedImportSpelling } from './import-managed-images.js';
import fs from 'node:fs';
import path from 'node:path';
import { Transform, pipeline } from 'node:stream';
import zlib from 'node:zlib';
import crc32 from 'crc/crc32';
import yauzl from 'yauzl';
import { SETTINGS_FILE, USER_DIRECTORY_TEMPLATE } from '../constants.js';
import { SECRETS_FILE } from '../endpoints/secrets.js';
import { ENTITY_DATE_ADDED_FILE } from '../entity-date-added.js';
import { ENTITY_LAST_CHAT_FILE } from '../entity-last-chat.js';
import { FILE_WRITE_RECOVERY_SUFFIX } from '../util.js';
import { serverDirectory } from '../server-directory.js';
import { inspectRoleplayFile, roleplayHash, roleplayStoreDirectory } from '../roleplay-store.js';
import { operationError } from './store.js';
import { BINARY_FILE_LIMIT } from './binary-files.js';
import { CORE_IMPORT_PARTS, IMPORT_PARTS, coreImportPath, importExclusionReason } from './import-content-policy.js';
import { uiText } from '../../public/scripts/ui-text.js';

const ROOT_FILES = [SETTINGS_FILE, SECRETS_FILE, ENTITY_DATE_ADDED_FILE, ENTITY_LAST_CHAT_FILE];
const ROOT_DIRECTORIES = [...new Set(Object.values(USER_DIRECTORY_TEMPLATE).filter(Boolean).map(value => value.split('/')[0]))];
// Folders written by Neconyan features rather than the user directory template; a bare file with one of these names is skipped.
const FEATURE_DIRECTORIES = ['mewmory', 'story-studio', 'boxes-and-kitties', 'litterbox'];
const COMPLETE_ACCOUNT_DIRECTORIES = [...new Set([...ROOT_DIRECTORIES, ...FEATURE_DIRECTORIES])];
const MARKERS = [SETTINGS_FILE, 'characters', 'chats', 'group chats', 'groups', 'User Avatars', 'worlds', 'OpenAI Settings', 'themes', 'extensions'];
const within = (candidate, parent) => candidate === parent || candidate.startsWith(parent + path.sep);
const overlaps = (left, right) => within(left, right) || within(right, left);
const canonicalPath = value => { try { return fs.realpathSync(value); } catch { return path.resolve(value); } };
const evidence = file => ({ rawHash: file.rawHash, physical: file.physical });
// Marks a ZIP entry whose own compressed bytes are unreadable, so the import skips only that file.
const damagedEntry = error => {
    if (error && error.name !== 'AbortError') error.importDamage ??= uiText('The file is damaged inside the ZIP.');
    return error;
};

function safeRelativePath(value) {
    if (typeof value !== 'string' || !value || value.length > 1000 || value.includes('\\') || value.includes('\0') || value.startsWith('/')) return null;
    const parts = value.replace(/\/$/, '').split('/');
    if (parts.some(part => !part || part === '.' || part === '..')) return null;
    return parts.join('/');
}

const GIT_EXTENSION_ROOT_FILES = new Set(['head', 'config', 'packed-refs', 'fetch_head', 'orig_head']);
const GIT_EXTENSION_ROOT_DIRECTORIES = new Set(['objects', 'refs', 'hooks', 'info']);

// Windows ignores trailing dots and spaces and matches names case-insensitively, so '.GIT.' and 'git~1' can name '.git'.
function isGitMetadataSegment(part) {
    const folded = part.replace(/[. ]+$/, '').toLowerCase();
    return folded === '.git' || /^\.git/i.test(part) || /^git~\d+$/i.test(folded);
}

function isGitMetadataPath(parts) {
    if (parts.some(isGitMetadataSegment)) return true;
    if (parts[0] !== USER_DIRECTORY_TEMPLATE.extensions || parts.length < 3) return false;
    const top = parts[2].replace(/[. ]+$/, '').toLowerCase();
    return parts.length === 3 ? GIT_EXTENSION_ROOT_FILES.has(top) || GIT_EXTENSION_ROOT_DIRECTORIES.has(top) : GIT_EXTENSION_ROOT_DIRECTORIES.has(top);
}

export function importRelativePath(value, { managedMetadata = false, completeAccount = false, stories = false } = {}) {
    const safe = safeRelativePath(value);
    if (!safe) return null;
    if (managedMetadata) assertManagedImportSpelling(safe);
    if (managedMetadata && safe === MANAGED_IMAGE_MARKER) return safe;
    const parts = safe.split('/');
    if (parts.some(part => /^\.neconyan-chat-[a-f0-9]{64}\.lock(?:\.owner)?$/.test(part))) return null;
    if (!(parts.length === 1 && ROOT_FILES.includes(parts[0])) && !(stories && parts[0] === 'story-studio') && !(completeAccount ? COMPLETE_ACCOUNT_DIRECTORIES : ROOT_DIRECTORIES).includes(parts[0])) return null;
    if (parts.at(-1).endsWith(FILE_WRITE_RECOVERY_SUFFIX) || parts.at(-1).endsWith('.sillybunny-write-recovery') || isGitMetadataPath(parts)) return null;
    // When items were first seen belongs to the server they were on. Here they start with their full time.
    if (parts[0] === 'litterbox' && (parts[1] === 'state.json' || parts[2]?.startsWith('.purging-'))) return null;
    return parts.join('/');
}

function directory(filename) {
    inspectRoleplayFile(path.join(filename, '.application-import-path-check'), 1, { allowMissingParent: true });
    const stat = fs.lstatSync(filename);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw operationError(uiText('The selected import source is not an ordinary folder.'), 400);
}

/** Resolve the same app/data/user-folder forms without following linked directories. */
export function resolveAccountImportRoot(input) {
    if (typeof input !== 'string' || !input.trim()) throw operationError(uiText('A SillyTavern folder path is required.'), 400);
    const root = path.resolve(input.trim());
    directory(root);
    const likely = candidate => MARKERS.some(marker => fs.existsSync(path.join(candidate, marker)));
    const data = path.basename(root) === 'data' ? root : path.join(root, 'data');
    const candidates = [];
    if (fs.existsSync(data)) {
        directory(data);
        candidates.push(...fs.readdirSync(data, { withFileTypes: true }).filter(entry => entry.isDirectory() && !entry.isSymbolicLink())
            .map(entry => path.join(data, entry.name)).filter(likely));
    }
    if (candidates.length === 1) return candidates[0];
    const preferred = candidates.find(candidate => path.basename(candidate) === 'default-user');
    if (preferred) return preferred;
    if (!candidates.length && likely(root)) return root;
    throw operationError(candidates.length ? uiText('Multiple user folders were found. Select the exact user folder.') : uiText('No importable user folder was found.'), 400);
}

export function captureFolderImport(base, sourcePath, { extensionsOnly = false, coreOnly = false, parts } = {}) {
    const stories = Boolean(coreOnly && parts?.includes('stories'));
    const sourceRoot = resolveAccountImportRoot(sourcePath);
    const targetRoot = path.resolve(base.directories.root);
    const resolvedSource = canonicalPath(sourceRoot);
    const activeDataRoot = typeof globalThis.DATA_ROOT === 'string' && globalThis.DATA_ROOT.trim() ? canonicalPath(globalThis.DATA_ROOT) : null;
    if (within(sourceRoot, targetRoot) || within(sourceRoot, roleplayStoreDirectory(base))
        || overlaps(resolvedSource, canonicalPath(targetRoot))
        || overlaps(resolvedSource, canonicalPath(roleplayStoreDirectory(base)))
        || (activeDataRoot && overlaps(resolvedSource, activeDataRoot))
        || overlaps(resolvedSource, canonicalPath(serverDirectory))) {
        throw operationError(uiText('The import source belongs to this account or its protected records.'), 400);
    }
    const files = [];
    const directories = [];
    const excluded = [];
    let visited = 0;
    let total = 0;
    const visit = (filename, relative, depth = 0) => {
        if (depth > 32 || visited++ >= 100000) throw operationError(uiText('The import exceeds its file or folder capacity.'), 413);
        if (within(filename, targetRoot) || within(filename, roleplayStoreDirectory(base))) throw operationError(uiText('The import source contains this account or its protected records.'), 400);
        const normalized = importRelativePath(relative, { managedMetadata: true, completeAccount: !extensionsOnly && !coreOnly, stories });
        const safe = safeRelativePath(relative);
        if (!safe || !normalized && !coreOnly) return;
        const stat = fs.lstatSync(filename);
        if (FEATURE_DIRECTORIES.includes(normalized) && stat.isFile()) return;
        if (coreOnly && (!normalized || !coreImportPath(normalized, stat.isDirectory(), parts))) {
            // Inventory excluded files without reading their contents or following links.
            if (stat.isDirectory() && !stat.isSymbolicLink()) {
                for (const entry of fs.readdirSync(filename).sort()) visit(path.join(filename, entry), `${safe}/${entry}`, depth + 1);
            } else excluded.push({ file: safe, reason: importExclusionReason(safe, parts) });
            return;
        }
        if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory())) throw operationError(uiText('Linked or special files cannot be imported.'), 400);
        if (stat.isDirectory()) {
            directory(filename); directories.push(normalized);
            for (const entry of fs.readdirSync(filename).sort()) visit(path.join(filename, entry), `${normalized}/${entry}`, depth + 1);
        } else {
            const file = inspectRoleplayFile(filename, BINARY_FILE_LIMIT);
            total += file.size;
            if (!Number.isSafeInteger(total)) throw operationError('The import byte count cannot be represented exactly.', 413);
            files.push({ relative: normalized, filename, size: file.size, evidence: evidence(file) });
        }
    };
    const selected = extensionsOnly ? [USER_DIRECTORY_TEMPLATE.extensions] : coreOnly ? fs.readdirSync(sourceRoot).sort() : [MANAGED_IMAGE_MARKER, ...ROOT_FILES, ...COMPLETE_ACCOUNT_DIRECTORIES];
    for (const relative of selected) if (coreOnly || fs.existsSync(path.join(sourceRoot, relative))) visit(path.join(sourceRoot, relative), relative);
    if (!files.length && (!coreOnly || !excluded.length)) throw operationError(uiText('No importable files were found in that folder.'), 400);
    return { sourceRoot, files, directories, total, ...(coreOnly ? { excluded } : {}) };
}

function openZip(source) {
    const fd = fs.openSync(source.filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const stat = fs.fstatSync(fd, { bigint: true });
    const physical = { dev: String(stat.dev), ino: String(stat.ino), birthtimeNs: String(stat.birthtimeNs) };
    if (roleplayHash(physical) !== roleplayHash(source.evidence.physical)) {
        fs.closeSync(fd); throw operationError('The retained ZIP changed before it was opened.');
    }
    return new Promise((resolve, reject) => yauzl.fromFd(fd, { lazyEntries: true, strictFileNames: true, autoClose: false }, (error, zip) => {
        if (error) { fs.closeSync(fd); reject(error); } else resolve(Object.assign(zip, { descriptor: fd }));
    }));
}

/** Read the central directory once, rejecting duplicate destinations and oversized expansion before writes. */
export async function captureZipImport(source, { coreOnly = false, parts } = {}) {
    const stories = Boolean(coreOnly && parts?.includes('stories'));
    const actual = inspectRoleplayFile(source.filename, BINARY_FILE_LIMIT);
    if (!actual || roleplayHash(evidence(actual)) !== roleplayHash(source.evidence)) throw operationError('The retained ZIP changed before inspection.');
    const zip = await openZip(source);
    const entries = [];
    try {
        await new Promise((resolve, reject) => {
            zip.on('error', reject);
            zip.on('end', resolve);
            zip.on('entry', entry => {
                try {
                    if (entries.length >= 100000) throw operationError(uiText('The ZIP exceeds its entry capacity.'), 413);
                    if (!Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize < 0 || !coreOnly && entry.uncompressedSize > BINARY_FILE_LIMIT) throw operationError(uiText('A ZIP entry exceeds its file capacity.'), 413);
                    entries.push({ name: entry.fileName, size: entry.uncompressedSize, attributes: entry.externalFileAttributes,
                        crc32: entry.crc32, compressedSize: entry.compressedSize, offset: entry.relativeOffsetOfLocalHeader });
                    zip.readEntry();
                } catch (error) { reject(error); }
            });
            zip.readEntry();
        });
    } finally { zip.close(); }
    const roots = new Set();
    for (const entry of entries) {
        if (entry.name.startsWith('__MACOSX/') || entry.name.endsWith('/')) continue;
        const segments = entry.name.split('/');
        const recognised = index => importRelativePath(segments.slice(index).join('/'), { managedMetadata: true, stories })
            && (!coreOnly || coreImportPath(segments.slice(index).join('/'), false, stories ? IMPORT_PARTS : CORE_IMPORT_PARTS));
        for (let index = 0; index < segments.length; index++) if (recognised(index)) {
            // A user may itself be named 'characters' or another recognised folder.
            if (segments[index - 1] === 'data' && recognised(index + 1)) index++;
            roots.add(segments.slice(0, index).join('/'));
            // Recognised names deeper inside a library are content, not another account.
            break;
        }
    }
    // Match folder imports: prefer modern account data over application-level assets.
    const modern = [...roots].filter(value => /(?:^|\/)data\/[^/]+$/.test(value));
    const candidates = modern.length ? modern : [...roots].filter(value => {
        if (!value) return true;
        const segments = value.split('/');
        while (segments.length) {
            segments.pop();
            if (roots.has(segments.join('/'))) return false;
        }
        return true;
    });
    const preferred = value => value === 'default-user' || value.endsWith('/default-user');
    const defaults = candidates.filter(preferred);
    if (candidates.length > 1 && defaults.length !== 1) throw operationError(uiText('Multiple user folders were found. Select the exact user folder and ZIP it separately.'), 400);
    const selected = defaults[0] ?? candidates[0];
    if (selected === undefined) throw operationError(uiText('The ZIP does not contain importable user data.'), 400);
    const files = [];
    const directories = [];
    const excluded = [];
    const seen = new Set();
    let total = 0;
    for (const entry of entries) {
        if (selected && !entry.name.startsWith(selected + '/')) continue;
        const value = selected ? entry.name.slice(selected.length + 1) : entry.name;
        const relative = importRelativePath(value, { managedMetadata: true, completeAccount: !coreOnly, stories });
        if (coreOnly && (!relative || !coreImportPath(relative, entry.name.endsWith('/'), parts))) {
            const safe = safeRelativePath(value);
            if (safe && !entry.name.endsWith('/')) excluded.push({ file: safe, reason: importExclusionReason(safe, parts) });
            continue;
        }
        if (!relative) continue;
        if (FEATURE_DIRECTORIES.includes(relative) && !entry.name.endsWith('/')) continue;
        if (entry.size > BINARY_FILE_LIMIT) throw operationError(uiText('A ZIP entry exceeds its file capacity.'), 413);
        const type = (entry.attributes >>> 16) & 0xf000;
        if (type && type !== 0x8000 && type !== 0x4000) throw operationError(uiText('Linked or special ZIP entries cannot be imported.'), 400);
        if (entry.name.endsWith('/')) { directories.push(relative); continue; }
        if (seen.has(relative)) throw operationError(uiText('The ZIP contains duplicate file destinations.'), 400);
        seen.add(relative); total += entry.size;
        if (!Number.isSafeInteger(total)) throw operationError('The ZIP byte count cannot be represented exactly.', 413);
        files.push({ relative, size: entry.size, zip: entry });
    }
    if (!files.length && (!coreOnly || !excluded.length)) throw operationError(uiText('The ZIP contains no importable files.'), 400);
    if (directories.some(relative => seen.has(relative))) throw operationError(uiText('A ZIP file also occupies a destination folder.'), 400);
    for (const file of files) {
        const parts = file.relative.split('/');
        while (parts.length > 1) { parts.pop(); if (seen.has(parts.join('/'))) throw operationError(uiText('A ZIP file also occupies a destination folder.'), 400); }
    }
    return { source, sourceRoot: selected, files, directories: [...new Set(directories)], total, ...(coreOnly ? { excluded } : {}) };
}

/**
 * Verify the retained ZIP once and index its central directory, so each captured
 * entry can be read without hashing the whole archive or rescanning it again.
 */
export async function openImportArchive(source) {
    const snapshot = stat => `${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
    const before = snapshot(fs.lstatSync(source.filename, { bigint: true }));
    const actual = inspectRoleplayFile(source.filename, BINARY_FILE_LIMIT);
    if (!actual || roleplayHash(evidence(actual)) !== roleplayHash(source.evidence)) throw operationError('The retained ZIP changed.');
    const zip = await openZip(source);
    const opened = snapshot(fs.fstatSync(zip.descriptor, { bigint: true }));
    const unchanged = () => zip.isOpen && snapshot(fs.fstatSync(zip.descriptor, { bigint: true })) === opened;
    const entries = new Map();
    try {
        if (before !== opened) throw operationError('The retained ZIP changed.');
        await new Promise((resolve, reject) => {
            zip.on('error', reject);
            zip.on('end', resolve);
            zip.on('entry', entry => {
                if (entries.size >= 100000) { reject(operationError(uiText('The ZIP exceeds its entry capacity.'), 413)); return; }
                entries.set(entry.relativeOffsetOfLocalHeader, entry);
                zip.readEntry();
            });
            zip.readEntry();
        });
    } catch (error) { zip.close(); throw error; }
    const open = captured => new Promise((resolve, reject) => {
        const entry = entries.get(captured.offset);
        if (!entry || entry.fileName !== captured.name || entry.uncompressedSize !== captured.size || entry.crc32 !== captured.crc32
            || entry.compressedSize !== captured.compressedSize) { reject(operationError('The captured ZIP entry changed.')); return; }
        if (!unchanged()) { reject(operationError('The retained ZIP changed.')); return; }
        zip.openReadStream(entry, (error, stream) => {
            if (error) { reject(damagedEntry(error)); return; }
            stream.once('error', damagedEntry);
            let size = 0, checksum = 0;
            const check = new Transform({
                transform(chunk, _encoding, callback) {
                    size += chunk.length;
                    if (size > captured.size) return callback(damagedEntry(operationError('The captured ZIP entry exceeded its size.')));
                    checksum = (zlib.crc32 ?? crc32)(chunk, checksum);
                    callback(null, chunk);
                },
                flush(callback) {
                    if (!unchanged()) return callback(operationError('The retained ZIP changed.'));
                    if (size !== captured.size || checksum !== captured.crc32) return callback(damagedEntry(operationError(uiText('The ZIP contains a damaged file.'), 400)));
                    callback();
                },
            });
            // pipeline forwards source errors and closes the source when the consumer stops.
            pipeline(stream, check, () => {});
            resolve(check);
        });
    });
    return {
        open,
        async read(captured, limit) {
            if (captured.size > limit) throw operationError(uiText('An imported file exceeds its structured capacity.'), 413);
            const stream = await open(captured);
            // Use events for compatibility with yauzl's stored-entry streams.
            const bytes = await new Promise((resolve, reject) => {
                const chunks = [];
                stream.on('data', chunk => chunks.push(chunk));
                stream.once('error', reject);
                stream.once('end', () => resolve(Buffer.concat(chunks)));
            });
            if (bytes.length !== captured.size) throw operationError('The captured ZIP entry changed.');
            return bytes;
        },
        close() { if (zip.isOpen) zip.close(); },
    };
}

/** Stream only the exact captured entry from the immutable, account-owned ZIP. */
export async function openCapturedZipEntry(source, captured) {
    const actual = inspectRoleplayFile(source.filename, BINARY_FILE_LIMIT);
    if (!actual || roleplayHash(evidence(actual)) !== roleplayHash(source.evidence)) throw operationError('The retained ZIP changed.');
    const zip = await openZip(source);
    return new Promise((resolve, reject) => {
        let found = false;
        const fail = error => { zip.close(); reject(error); };
        zip.on('error', fail);
        zip.on('end', () => { if (!found) fail(operationError('The captured ZIP entry is missing.')); });
        zip.on('entry', entry => {
            if (entry.fileName !== captured.name) { zip.readEntry(); return; }
            found = true;
            if (entry.uncompressedSize !== captured.size || entry.crc32 !== captured.crc32 || entry.compressedSize !== captured.compressedSize
                || entry.relativeOffsetOfLocalHeader !== captured.offset) { fail(operationError('The captured ZIP entry changed.')); return; }
            zip.openReadStream(entry, (error, stream) => {
                if (error) { fail(error); return; }
                stream.once('close', () => zip.close());
                stream.once('error', () => zip.close());
                resolve(stream);
            });
        });
        zip.readEntry();
    });
}
