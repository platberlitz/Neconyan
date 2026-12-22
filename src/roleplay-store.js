import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual, TextDecoder, types } from 'node:util';
import sanitize from 'sanitize-filename';
import { acquireChatFileLock, getChatFileLockPath } from './chat-file-lock.js';
import { assertDataRootRepairOwner } from './data-root-owner.js';
import { canonical, canonicalSha256, getJob, isStrictJsonTree, retireJobStore, validateOwner } from './jobs/store.js';
import { preserveMeowerReceipts } from './meower-retirement.js';
import { saveResetContent, loadResetContent, installResetContent } from './account-reset-content.js';
import { decodeFileWriteRecovery, fsyncDirectorySync, setFileWriteRecoveryGuard, tryWriteFileSync, FILE_WRITE_RECOVERY_SUFFIX, FILE_WRITE_RECOVERY_MAX_BYTES } from './util.js';

export const ROLEPLAY_STORE_MAX_BYTES = 16 * 1024 * 1024;
export const ROLEPLAY_RECOVERY_RESERVE_BYTES = 256 * 1024;
export const ROLEPLAY_LARGEST_PHYSICAL = Object.freeze(Object.fromEntries(['dev', 'ino', 'birthtimeNs'].map(key => [key, '9'.repeat(30)])));
const HASH = /^[a-f0-9]{64}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const PENDING_MAX_BYTES = 64 * 1024;
const SUBMISSION_RESULT_MAX_BYTES = 2 * 1024;
export const ROLEPLAY_IMPORT_MAX_OUTPUTS = 64;
const IMPORT_RESULT_MAX_BYTES = 32 * 1024;
const DEFER_SEQUENCE_MAX_LENGTH = 256;
const RESERVED_IDENTIFIERS = new Set(['.', '..', '__proto__', 'constructor', 'prototype']);
const ROLEPLAY_UNBOUND_EXTENSION_SETTINGS = Object.freeze(['neconyan_conversation', 'dialogue-colors']);
const ROLEPLAY_SETTINGS_HASH_TOP_LEVEL_BOOKKEEPING = new Set(['_version', '_settingsRevision', 'accountStorage']);
const ROLEPLAY_SETTINGS_HASH_UNBOUND_EXTENSIONS = new Set(ROLEPLAY_UNBOUND_EXTENSION_SETTINGS);
const ROLEPLAY_SETTINGS_HASH_UNBOUND_POWER_USER = new Set(['reply_generation_location']);
// A guard token is roughly one machine word. The cap keeps a pathological
// settings object from turning the cache entry itself into a memory problem.
const ROLEPLAY_SETTINGS_HASH_GUARD_MAX_TOKENS = 2 * 1024 * 1024;
const SETTINGS_HASH_PRIMITIVE = 0;
const SETTINGS_HASH_ARRAY = 1;
const SETTINGS_HASH_OBJECT = 2;
const settingsHashCache = new WeakMap();
const leases = new WeakMap();
const observedAccounts = new Map();
const activeAccountLeases = new Map();
const failedAccountLockCleanups = new WeakSet();

/** Preserve the original failure while letting startup distinguish an unsafe cleanup. */
export function roleplayLockCleanupFailed(failure) {
    return failedAccountLockCleanups.has(failure);
}

export function roleplayError(code, message, status = 409) {
    return Object.assign(new Error(message), { code, status });
}

export function roleplayHash(value) {
    // A value that is already a strict JSON tree needs no stringify, parse and compare round trip,
    // which for a whole chat held three extra copies of it. Anything else takes the checked path.
    let strict = false;
    try { strict = isStrictJsonTree(value); } catch { /* The checked path below reports it as it always has. */ }
    if (strict) return canonicalSha256(value);
    const json = JSON.stringify(value);
    if (json === undefined || !isDeepStrictEqual(JSON.parse(json), value)) {
        throw roleplayError('ROLEPLAY_INVALID', 'Roleplay identity requires JSON-only values.', 400);
    }
    return crypto.createHash('sha256').update(canonical(value)).digest('hex');
}

/*
 * Loaded settings are long-lived shared snapshots (readJsonShared and
 * readRoleplaySettingsJson reuse the parsed object while the file is unchanged),
 * and roleplaySettingsHash is called several times for one reply. The hash is
 * therefore cached per parsed object, but identity alone is not proof: callers
 * may still mutate the object. A guard records every key and value that the
 * canonical hash binds, so a cache hit proves the tree is unchanged. Any
 * mutation, including a new object with identical contents, either matches the
 * same canonical JSON and is safe to reuse, or falls through to a fresh hash.
 * Below the root only plain Object.prototype data is trusted: null prototypes,
 * accessors and proxies are never cached and always take the fresh-hash path.
 * The cache is keyed weakly by the parsed object and is never shared across
 * accounts or files.
 */

/** Read an own data property without invoking an accessor. */
function settingsHashDataDescriptor(value, key) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor && Object.hasOwn(descriptor, 'value') ? descriptor : null;
}

function captureSettingsHashGuardValue(value, tokens) {
    if (types.isProxy(value)) return false;
    if (Array.isArray(value)) {
        if (Object.getPrototypeOf(value) !== Array.prototype || tokens.length > ROLEPLAY_SETTINGS_HASH_GUARD_MAX_TOKENS) return false;
        tokens.push(SETTINGS_HASH_ARRAY, value.length);
        for (let index = 0; index < value.length; index++) {
            if (tokens.length > ROLEPLAY_SETTINGS_HASH_GUARD_MAX_TOKENS) return false;
            const descriptor = settingsHashDataDescriptor(value, String(index));
            if (!descriptor || !captureSettingsHashGuardValue(descriptor.value, tokens)) return false;
        }
        return true;
    }
    if (value && typeof value === 'object') {
        const prototype = Object.getPrototypeOf(value);
        if (prototype !== Object.prototype || tokens.length > ROLEPLAY_SETTINGS_HASH_GUARD_MAX_TOKENS) return false;
        const keys = Object.keys(value);
        tokens.push(SETTINGS_HASH_OBJECT, keys.length);
        for (const key of keys) {
            if (tokens.length > ROLEPLAY_SETTINGS_HASH_GUARD_MAX_TOKENS) return false;
            const descriptor = settingsHashDataDescriptor(value, key);
            if (!descriptor) return false;
            tokens.push(key);
            if (!captureSettingsHashGuardValue(descriptor.value, tokens)) return false;
        }
        return true;
    }
    if (value === null || typeof value === 'string' || typeof value === 'boolean'
        || (typeof value === 'number' && Number.isFinite(value))) {
        tokens.push(SETTINGS_HASH_PRIMITIVE, value);
        return true;
    }
    return false;
}

/** Capture an object view with the same keys roleplaySettingsHash removes. */
function captureSettingsHashGuardRecord(value, tokens, unbound) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return captureSettingsHashGuardValue(value, tokens);
    if (types.isProxy(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype || tokens.length > ROLEPLAY_SETTINGS_HASH_GUARD_MAX_TOKENS) return false;
    const allKeys = Object.keys(value);
    const keys = [];
    const values = [];
    for (const key of allKeys) {
        const descriptor = settingsHashDataDescriptor(value, key);
        if (!descriptor) return false;
        if (!unbound.has(key)) {
            keys.push(key);
            values.push(descriptor.value);
        }
    }
    tokens.push(SETTINGS_HASH_OBJECT, keys.length);
    for (let index = 0; index < keys.length; index++) {
        if (tokens.length > ROLEPLAY_SETTINGS_HASH_GUARD_MAX_TOKENS) return false;
        tokens.push(keys[index]);
        if (!captureSettingsHashGuardValue(values[index], tokens)) return false;
    }
    return true;
}

function captureSettingsHashGuard(settings) {
    if (types.isProxy(settings)) return null;
    const tokens = [];
    try {
        const allKeys = Object.keys(settings);
        const keys = [];
        const values = [];
        for (const key of allKeys) {
            const descriptor = settingsHashDataDescriptor(settings, key);
            if (!descriptor) return null;
            if (!ROLEPLAY_SETTINGS_HASH_TOP_LEVEL_BOOKKEEPING.has(key)) {
                keys.push(key);
                values.push(descriptor.value);
            }
        }
        tokens.push(SETTINGS_HASH_OBJECT, keys.length);
        for (let index = 0; index < keys.length; index++) {
            if (tokens.length > ROLEPLAY_SETTINGS_HASH_GUARD_MAX_TOKENS) return null;
            const key = keys[index];
            const value = values[index];
            tokens.push(key);
            const captured = key === 'extension_settings'
                ? captureSettingsHashGuardRecord(value, tokens, ROLEPLAY_SETTINGS_HASH_UNBOUND_EXTENSIONS)
                : key === 'power_user'
                    ? captureSettingsHashGuardRecord(value, tokens, ROLEPLAY_SETTINGS_HASH_UNBOUND_POWER_USER)
                    : captureSettingsHashGuardValue(value, tokens);
            if (!captured) return null;
        }
        return tokens.length <= ROLEPLAY_SETTINGS_HASH_GUARD_MAX_TOKENS ? tokens : null;
    } catch {
        return null;
    }
}

function settingsHashGuardValueMatches(value, tokens, cursor) {
    if (types.isProxy(value)) return false;
    const kind = tokens[cursor.index++];
    if (kind === SETTINGS_HASH_PRIMITIVE) return Object.is(value, tokens[cursor.index++]);
    if (kind === SETTINGS_HASH_ARRAY) {
        const length = tokens[cursor.index++];
        if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype
            || Reflect.ownKeys(value).length !== length + 1 || value.length !== length) return false;
        for (let index = 0; index < length; index++) {
            const descriptor = settingsHashDataDescriptor(value, String(index));
            if (!descriptor || !settingsHashGuardValueMatches(descriptor.value, tokens, cursor)) return false;
        }
        return true;
    }
    if (kind !== SETTINGS_HASH_OBJECT || !value || typeof value !== 'object' || Array.isArray(value)) return false;
    if (Object.getPrototypeOf(value) !== Object.prototype) return false;
    const count = tokens[cursor.index++];
    const keys = Object.keys(value);
    if (keys.length !== count || Reflect.ownKeys(value).length !== keys.length) return false;
    for (let index = 0; index < count; index++) {
        const key = tokens[cursor.index++];
        const descriptor = settingsHashDataDescriptor(value, key);
        if (!descriptor || !settingsHashGuardValueMatches(descriptor.value, tokens, cursor)) return false;
    }
    return true;
}

function settingsHashGuardRecordMatches(value, tokens, cursor, unbound) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return settingsHashGuardValueMatches(value, tokens, cursor);
    if (types.isProxy(value)) return false;
    if (Object.getPrototypeOf(value) !== Object.prototype) return false;
    if (tokens[cursor.index++] !== SETTINGS_HASH_OBJECT) return false;
    const count = tokens[cursor.index++];
    const allKeys = Object.keys(value);
    if (Reflect.ownKeys(value).length !== allKeys.length) return false;
    let current = 0;
    for (const key of allKeys) {
        if (!settingsHashDataDescriptor(value, key)) return false;
        if (!unbound.has(key)) current++;
    }
    if (current !== count) return false;
    for (let index = 0; index < count; index++) {
        const key = tokens[cursor.index++];
        if (unbound.has(key) || !Object.hasOwn(value, key) || !settingsHashGuardValueMatches(value[key], tokens, cursor)) return false;
    }
    return true;
}

function settingsHashGuardMatches(settings, tokens) {
    if (types.isProxy(settings)) return false;
    const cursor = { index: 0 };
    if (tokens[cursor.index++] !== SETTINGS_HASH_OBJECT) return false;
    const count = tokens[cursor.index++];
    const allKeys = Object.keys(settings);
    if (Reflect.ownKeys(settings).length !== allKeys.length) return false;
    for (const key of allKeys) if (!settingsHashDataDescriptor(settings, key)) return false;
    let current = 0;
    for (const key of allKeys) if (!ROLEPLAY_SETTINGS_HASH_TOP_LEVEL_BOOKKEEPING.has(key)) current++;
    if (current !== count) return false;
    for (let index = 0; index < count; index++) {
        const key = tokens[cursor.index++];
        if (ROLEPLAY_SETTINGS_HASH_TOP_LEVEL_BOOKKEEPING.has(key) || !Object.hasOwn(settings, key)) return false;
        const value = settings[key];
        const matched = key === 'extension_settings'
            ? settingsHashGuardRecordMatches(value, tokens, cursor, ROLEPLAY_SETTINGS_HASH_UNBOUND_EXTENSIONS)
            : key === 'power_user'
                ? settingsHashGuardRecordMatches(value, tokens, cursor, ROLEPLAY_SETTINGS_HASH_UNBOUND_POWER_USER)
                : settingsHashGuardValueMatches(value, tokens, cursor);
        if (!matched) return false;
    }
    return cursor.index === tokens.length;
}

function cachedRoleplaySettingsHash(settings) {
    const cached = settingsHashCache.get(settings);
    if (!cached?.guard) return null;
    try {
        return settingsHashGuardMatches(settings, cached.guard) ? cached.hash : null;
    } catch {
        return null;
    }
}

/**
 * Bind saved settings without the page's own bookkeeping. The save counters, the
 * page's mirrored browser storage, the Conversation store and the dialogue colour
 * counts change on routine page saves (input history, Conversation sync, a reply
 * being shown while it streams), and no server generation reads them (dialogue
 * colours reach the prompt through the captured macro), so a reply accepted a
 * moment earlier must not be refused because of them. The reply location is read
 * only before a job is submitted; changing it during a running reply must not
 * invalidate that reply's settings proof or drop an Agent result.
 */
export function roleplaySettingsHash(settings) {
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return roleplayHash(settings ?? null);
    const cached = cachedRoleplaySettingsHash(settings);
    if (cached !== null) return cached;
    const bound = { ...settings };
    for (const key of ROLEPLAY_SETTINGS_HASH_TOP_LEVEL_BOOKKEEPING) delete bound[key];
    const extensions = bound.extension_settings;
    if (extensions && typeof extensions === 'object' && !Array.isArray(extensions)
        && ROLEPLAY_UNBOUND_EXTENSION_SETTINGS.some(key => Object.hasOwn(extensions, key))) {
        bound.extension_settings = { ...extensions };
        for (const key of ROLEPLAY_UNBOUND_EXTENSION_SETTINGS) delete bound.extension_settings[key];
    }
    const powerUser = bound.power_user;
    if (powerUser && typeof powerUser === 'object' && !Array.isArray(powerUser)
        && Object.hasOwn(powerUser, 'reply_generation_location')) {
        bound.power_user = { ...powerUser };
        delete bound.power_user.reply_generation_location;
    }
    const hash = roleplayHash(bound);
    settingsHashCache.set(settings, { hash, guard: captureSettingsHashGuard(settings) });
    return hash;
}

export function roleplayPathKey(stamp, kind, locator) {
    return roleplayHash([stamp.accountId, stamp.dataEpoch, kind, locator]);
}

export function roleplayAvatarOwner(avatar) {
    // Existing character storage removes the first occurrence, including embedded '.png'.
    return avatar.replace('.png', '');
}

export function validRoleplayAvatar(value) {
    return typeof value === 'string' && value.endsWith('.png') && Buffer.byteLength(value) <= 255
        && !/[\\/\0]/.test(value) && (process.platform !== 'win32' || value === sanitize(value))
        && roleplayAvatarOwner(value).length > 0 && !RESERVED_IDENTIFIERS.has(roleplayAvatarOwner(value));
}

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const integer = value => Number.isSafeInteger(value) && value >= 0;
const damaged = () => roleplayError('ROLEPLAY_STORE_DAMAGED', 'Protected Roleplay evidence needs recovery and was left untouched.');

// Deliberately contains no path, account identifier, stat values or file content.
function protectedReadRefusal(reason, changedFields = []) {
    return Object.assign(damaged(), { protectedRead: { stage: 'protected-read', reason, changedFields } });
}

/** This directory is a sibling of user data, never an imported or reset user file. */
export function roleplayStoreDirectory({ owner, directories }) {
    validateOwner(owner);
    if (typeof directories?.root !== 'string' || !path.isAbsolute(directories.root)
        || path.basename(directories.root) !== owner || owner.startsWith('_')) {
        throw roleplayError('ROLEPLAY_INVALID', 'Roleplay storage requires server-resolved account directories.', 400);
    }
    return path.join(path.dirname(directories.root), '_roleplay', crypto.createHash('sha256').update(owner).digest('hex'));
}

function directory(filePath, create = false, allowMissing = false) {
    const parent = path.dirname(filePath);
    if (parent !== filePath && directory(parent, false, allowMissing) === false) return false;
    try {
        const stat = fs.lstatSync(filePath);
        if (!stat.isDirectory() || stat.isSymbolicLink()) throw protectedReadRefusal('unsafe-directory');
    } catch (error) {
        if (error.code === 'ENOENT' && allowMissing && !create) return false;
        if (error.code !== 'ENOENT' || !create) throw error;
        fs.mkdirSync(filePath, { mode: 0o700 });
        fsyncDirectorySync(parent);
    }
    return true;
}

/** Only a recorded lifecycle operation may call this for its server-resolved destination. */
export function createRoleplayDirectory(filename, ownedRoot) {
    if (!path.isAbsolute(filename) || !path.isAbsolute(ownedRoot)) throw damaged();
    filename = path.resolve(filename);
    ownedRoot = path.resolve(ownedRoot);
    if (filename !== ownedRoot && !filename.startsWith(ownedRoot + path.sep)) throw damaged();
    if (filename === ownedRoot) {
        directory(ownedRoot);
        return;
    }
    const parent = path.dirname(filename);
    createRoleplayDirectory(parent, ownedRoot);
    directory(filename, true);
    // An existing entry may be left by a mkdir whose parent flush failed.
    fsyncDirectorySync(parent);
}

function prepareDirectory(scope) {
    const root = roleplayStoreDirectory(scope);
    directory(path.dirname(root), true);
    directory(root, true);
    return root;
}

export function readRoleplayFile(filename, limit = ROLEPLAY_STORE_MAX_BYTES, { flush = false, allowMissingParent = false } = {}) {
    return readProtectedFile(filename, limit, { flush, allowMissingParent, collectBytes: true });
}

/** The same physical and content checks without allocating the whole binary file. */
export function inspectRoleplayFile(filename, limit, { flush = false, allowMissingParent = false } = {}) {
    return readProtectedFile(filename, limit, { flush, allowMissingParent, collectBytes: false });
}

/**
 * Recursively validates every ancestor of the parent directory and the file's
 * regular-file, hard-link and size shape without reading its bytes. Missing
 * files return null; missing parents follow the same allowMissingParent rules
 * as readRoleplayFile. Callers that must fail before opening or locking a path
 * can use this without duplicating the protected path checks.
 */
export function inspectRoleplayFileStat(filename, limit = ROLEPLAY_STORE_MAX_BYTES, { allowMissingParent = false } = {}) {
    if (directory(path.dirname(filename), false, allowMissingParent) === false) return null;
    let stat;
    try { stat = fs.lstatSync(filename, { bigint: true }); } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
    }
    // A regular single-link file above the limit is only too large, not unsafe.
    // The refusal keeps ROLEPLAY_STORE_DAMAGED; readers that can name the
    // problem, such as settings reads, check the reason.
    if (!stat.isFile() || stat.nlink !== 1n) throw protectedReadRefusal('unsafe-file');
    if (stat.size > BigInt(limit)) throw protectedReadRefusal('file-too-large');
    return stat;
}

/** Whether two bigint stats are one single-linked regular file with the same size and change times. */
export function sameRoleplayFileStat(left, right) {
    return Boolean(left && right) && left.isFile() && right.isFile() && left.nlink === 1n && right.nlink === 1n
        && ['dev', 'ino', 'birthtimeNs', 'size', 'mtimeNs', 'ctimeNs'].every(key => left[key] === right[key]);
}

/** The physical identity protected records keep for a file, from its bigint stat. */
export function roleplayFilePhysical(stat) {
    return { dev: String(stat.dev), ino: String(stat.ino), birthtimeNs: String(stat.birthtimeNs) };
}

// The final stat of each protected read, kept by its result, so a holder of that result can prove the path still
// names the very file it read, unchanged, without reading it again.
const observedStats = new WeakMap();

/**
 * Whether `filename` still names the exact file `file` was read from: the same safe path, identity, size and
 * change times. Only a result of a protected read in this process carries that proof; anything else is false.
 */
export function sameRoleplayFile(filename, file, limit = ROLEPLAY_STORE_MAX_BYTES) {
    const observed = file && observedStats.get(file);
    return Boolean(observed) && sameRoleplayFileStat(inspectRoleplayFileStat(filename, limit), observed);
}

function readProtectedHandle(filename, limit, fd, { flush, collectBytes }, stat = inspectRoleplayFileStat(filename, limit)) {
    const current = fs.fstatSync(fd, { bigint: true });
    if (!stat || !sameRoleplayFileStat(current, stat)) throw protectedReadRefusal('opened-file-changed');
    const size = Number(stat.size);
    // A short read is refused below, so a collected buffer is always fully written before it is used.
    const bytes = collectBytes ? Buffer.allocUnsafe(size) : Buffer.alloc(Math.min(size, 64 * 1024));
    const hash = crypto.createHash('sha256');
    let offset = 0;
    while (offset < size) {
        const start = collectBytes ? offset : 0;
        const read = fs.readSync(fd, bytes, start, Math.min(bytes.length - start, size - offset), offset);
        if (!read) break;
        hash.update(bytes.subarray(start, start + read));
        offset += read;
    }
    if (flush) {
        fs.fsyncSync(fd);
        fsyncDirectorySync(path.dirname(filename));
    }
    const after = fs.fstatSync(fd, { bigint: true });
    if (offset !== size) throw protectedReadRefusal('short-read');
    const finalPath = inspectRoleplayFileStat(filename, limit);
    if (!finalPath || !sameRoleplayFileStat(finalPath, after)) throw protectedReadRefusal('path-changed');
    if (!sameRoleplayFileStat(after, stat)) {
        const changedFields = ['dev', 'ino', 'birthtimeNs', 'size', 'mtimeNs', 'ctimeNs', 'nlink']
            .filter(key => after[key] !== stat[key]);
        const metadataOnly = after.isFile() && stat.isFile() && after.nlink === 1n && stat.nlink === 1n
            && changedFields.length > 0 && changedFields.every(key => key === 'birthtimeNs' || key === 'ctimeNs');
        throw protectedReadRefusal(metadataOnly ? 'metadata-changed' : 'file-changed', changedFields);
    }
    const result = { ...(collectBytes ? { bytes } : { size }), rawHash: hash.digest('hex'), physical: roleplayFilePhysical(after) };
    observedStats.set(result, after);
    return result;
}

function readProtectedFile(filename, limit, { flush, allowMissingParent, collectBytes }) {
    const stat = inspectRoleplayFileStat(filename, limit, { allowMissingParent });
    if (!stat) return null;
    const fd = fs.openSync(filename, (flush ? fs.constants.O_RDWR : fs.constants.O_RDONLY)
        | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
    try {
        return readProtectedHandle(filename, limit, fd, { flush, collectBytes }, stat);
    } finally { fs.closeSync(fd); }
}

/** Synchronous publication proof: keep this exact file open until the callback returns. */
export function withRoleplayFileHandle(filename, limit, callback, { flush = true } = {}) {
    const stat = inspectRoleplayFileStat(filename, limit);
    if (!stat) throw damaged();
    const fd = fs.openSync(filename, fs.constants.O_RDWR | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
    try {
        const initial = readProtectedHandle(filename, limit, fd, { flush, collectBytes: false }, stat);
        // Explicit-position reads also work after the same descriptor has followed a rename.
        return callback(initial, target => readProtectedHandle(target, limit, fd, { flush: false, collectBytes: false }));
    } finally { fs.closeSync(fd); }
}

/** An oversized sidecar component cannot exist; errors on the active path or its parents still propagate. */
export function readRoleplayWriteJournal(filename, options = {}) {
    const journalPath = filename + FILE_WRITE_RECOVERY_SUFFIX;
    try { return readRoleplayFile(journalPath, FILE_WRITE_RECOVERY_MAX_BYTES, options); } catch (error) {
        if (error.code === 'ENAMETOOLONG' && error.path === journalPath && Buffer.byteLength(path.basename(journalPath)) > 255) return null;
        throw error;
    }
}

function decodeJson(file) {
    if (!file) return undefined;
    try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(file.bytes)); } catch { throw damaged(); }
}

function assertSameFile(current, expected) {
    if ((!current !== !expected) || (current && (current.rawHash !== expected.rawHash || !isDeepStrictEqual(current.physical, expected.physical)))) {
        throw roleplayError('ROLEPLAY_STORE_CHANGED', 'Protected Roleplay evidence changed after it was read and was left untouched.');
    }
}

function writeJson(filename, value, expected = null) {
    const text = JSON.stringify(value);
    const limit = path.basename(filename) === 'identity.json' ? 4096 : ROLEPLAY_STORE_MAX_BYTES;
    if (Buffer.byteLength(text) > limit) throw roleplayError('ROLEPLAY_STORE_FULL', 'Protected Roleplay evidence is full.', 413);
    const intendedHash = crypto.createHash('sha256').update(text).digest('hex');
    const validateBeforeReplace = () => assertSameFile(readRoleplayFile(filename, limit), expected);
    validateBeforeReplace();
    try {
        tryWriteFileSync(filename, text, { encoding: 'utf8', mode: 0o600 }, expected
            ? { replaceFileOnly: true, expectedFileIdentity: { dev: BigInt(expected.physical.dev), ino: BigInt(expected.physical.ino) }, validateBeforeReplace }
            : { expectedFileAbsent: true, durable: true, preserveOnCreateError: true });
        const written = readRoleplayFile(filename, limit);
        if (!written || written.bytes.toString('utf8') !== text) throw damaged();
        return written;
    } catch (cause) {
        throw Object.assign(roleplayError('ROLEPLAY_STORE_UNCERTAIN', 'Reconcile protected Roleplay evidence before retrying this operation.'),
            { cause, roleplayWriteUncertain: true, publication: path.basename(filename), intendedHash });
    }
}

/** Pure path-safety rule mirrored from generation/roleplay-source.js for stored records. */
function safeIdentifier(value) {
    return typeof value === 'string' && value.length > 0 && value.length <= 256
        && value === sanitize(value) && !RESERVED_IDENTIFIERS.has(value);
}

/** The exact locator a resource of this kind may persist, or null when malformed. */
function storedLocator(kind, value) {
    if (kind === 'chat') {
        if (!object(value) || typeof value.group !== 'boolean'
            || Object.keys(value).some(key => !['group', 'chat', 'avatar'].includes(key)) || !safeIdentifier(value.chat)) return null;
        if (value.group) return value.avatar ? null : { group: true, chat: value.chat };
        return validRoleplayAvatar(value.avatar) ? { group: false, chat: value.chat, avatar: value.avatar } : null;
    }
    if (kind === 'character') {
        return object(value) && Object.keys(value).length === 1 && validRoleplayAvatar(value.avatar) ? { avatar: value.avatar } : null;
    }
    if (kind === 'group') {
        return object(value) && Object.keys(value).length === 1 && safeIdentifier(value.groupId) ? { groupId: value.groupId } : null;
    }
    return null;
}

function isStoredLocator(kind, value) {
    const normalised = storedLocator(kind, value);
    return normalised !== null && isDeepStrictEqual(normalised, value);
}

function encodedBytes(value) {
    try { return Buffer.byteLength(canonical(value)); } catch { return Infinity; }
}

function validIntegrity(value) {
    return typeof value === 'string';
}

function validBackup(value) {
    return object(value) && typeof value.deferBackup === 'boolean'
        && Object.keys(value).every(key => ['deferBackup', 'deferSequenceId'].includes(key))
        && (value.deferSequenceId === undefined
            || (typeof value.deferSequenceId === 'string' && value.deferSequenceId.length <= DEFER_SEQUENCE_MAX_LENGTH));
}

function validAfter(after) {
    return object(after) && integer(after.revision) && after.revision >= 1
        && HASH.test(after.rawHash) && HASH.test(after.contentHash) && validIntegrity(after.integrity)
        && integer(after.byteLength) && after.byteLength <= 64 * 1024 * 1024
        && (after.writeId === null || UUID.test(after.writeId)) && after.payload === 'chat.after.jsonl';
}

const MESSAGE_ANCHOR_KEYS = ['index', 'recordHash', 'selectedSwipeId', 'selectedSwipeHash', 'selectedSwipeInfoHash'];
const RANGE_ANCHOR_KEYS = ['start', 'count', 'recordsHash', 'prefixHash', 'suffixHash'];

function validMessageAnchor(value) {
    return object(value) && Object.keys(value).length === MESSAGE_ANCHOR_KEYS.length
        && MESSAGE_ANCHOR_KEYS.every(key => Object.hasOwn(value, key))
        && integer(value.index) && HASH.test(value.recordHash) && HASH.test(value.selectedSwipeHash) && HASH.test(value.selectedSwipeInfoHash)
        && (value.selectedSwipeId === null || typeof value.selectedSwipeId === 'string' || Number.isFinite(value.selectedSwipeId));
}

function validRangeAnchor(value) {
    return object(value) && Object.keys(value).length === RANGE_ANCHOR_KEYS.length
        && RANGE_ANCHOR_KEYS.every(key => Object.hasOwn(value, key))
        && integer(value.start) && integer(value.count) && value.count >= 1
        && HASH.test(value.recordsHash) && HASH.test(value.prefixHash) && HASH.test(value.suffixHash);
}

function validSubmissionResult(value) {
    if (value?.kind === 'candidate') {
        return object(value) && Object.keys(value).length === 4 && ['text', 'tool-turn'].includes(value.turnKind)
            && value.candidateArtifact === 'roleplay-candidate'
            && HASH.test(value.proofHash);
    }
    if (value?.kind === 'lifecycle') {
        return object(value) && Object.keys(value).length === 9 && value.mode === 'lifecycle' && LIFECYCLE_ACTION.test(value.action)
            && UUID.test(value.instanceId) && integer(value.revision) && value.revision >= 1 && HASH.test(value.rawHash)
            && value.integrity === '' && UUID.test(value.writeId) && value.changed === true;
    }
    if (value?.kind === 'import') {
        return object(value) && value.mode === 'create' && value.changed === true
            && UUID.test(value.instanceId) && value.revision === 1 && HASH.test(value.rawHash)
            && typeof value.integrity === 'string' && UUID.test(value.writeId)
            && Array.isArray(value.names) && value.names.length >= 1 && value.names.length <= ROLEPLAY_IMPORT_MAX_OUTPUTS
            && value.names.every(name => typeof name === 'string' && name.length > 0 && name.length <= 256)
            && Array.isArray(value.outputs) && value.outputs.length === value.names.length
            && value.outputs.every((output, index) => object(output) && output.name === value.names[index]
                && UUID.test(output.instanceId) && HASH.test(output.rawHash) && UUID.test(output.writeId))
            && (value.group === null || (object(value.group) && typeof value.group.id === 'string' && HASH.test(value.group.rawHash)))
            && (value.character === undefined || (value.group === null && object(value.character)
                && validRoleplayAvatar(value.character.avatar) && UUID.test(value.character.instanceId)))
            && value.outputs[0].instanceId === value.instanceId && value.outputs[0].rawHash === value.rawHash
            && encodedBytes(value) <= IMPORT_RESULT_MAX_BYTES;
    }
    return object(value) && UUID.test(value.instanceId) && integer(value.revision) && value.revision >= 1
        && HASH.test(value.rawHash) && validIntegrity(value.integrity) && UUID.test(value.writeId)
        && typeof value.changed === 'boolean' && ['update', 'create'].includes(value.mode)
        && (value.kind === undefined || (value.kind === 'group' && value.mode === 'update' && typeof value.rawChanged === 'boolean'))
        && (value.mode !== 'create' || (value.revision === 1 && value.changed))
        && encodedBytes(value) <= SUBMISSION_RESULT_MAX_BYTES;
}

function validCleanup(value) {
    if (!object(value) || Object.keys(value).length !== 2 || !object(value.payloads)) return false;
    if (Object.keys(value.payloads).some(name => LIFECYCLE_PAYLOAD.test(name))) {
        return value.journal === null && Object.entries(value.payloads).every(([name, hash]) => LIFECYCLE_PAYLOAD.test(name) && HASH.test(hash));
    }
    if (Object.hasOwn(value.payloads, 'import.chat.0.jsonl')) {
        return value.journal === null && Object.keys(value.payloads).every(name =>
            /^import\.chat\.\d+\.jsonl$|^import\.memory\.\d+\.(?:archive|guard)\.json$|^import\.group\.after\.json$|^import\.character\.png$/.test(name)
                && HASH.test(value.payloads[name]));
    }
    if (Object.hasOwn(value.payloads, 'group.after.json')) {
        return Object.keys(value.payloads).length === 1 && HASH.test(value.payloads['group.after.json']) && value.journal === null;
    }
    if (!HASH.test(value.payloads['chat.after.jsonl'])
        || Object.hasOwn(value.payloads, 'memory.archive.json') !== Object.hasOwn(value.payloads, 'memory.guard.json')
        || Object.entries(value.payloads).some(([name, hash]) => !['chat.after.jsonl', 'memory.archive.json', 'memory.guard.json'].includes(name) || !HASH.test(hash))) return false;
    return value.journal === null || (object(value.journal) && Object.keys(value.journal).length === 3
        && isStoredLocator('chat', value.journal.locator) && HASH.test(value.journal.rawHash) && validPhysical(value.journal.physical));
}

function validateState(state, identity) {
    if (!object(state) || state.schema !== 1 || state.storageId !== identity.storageId || state.owner !== identity.owner
        || !UUID.test(state.accountId) || !integer(state.dataEpoch) || state.dataEpoch < 1 || !integer(state.revision)
        || !['ready', 'maintenance', 'deleted', 'recovery-required'].includes(state.status)
        || !object(state.paths) || !object(state.resources) || !object(state.submissions)
        || (state.pending !== null && !object(state.pending))) throw damaged();
    // Absent keeps account records written before folder placement was recorded readable. A
    // present value must be a complete physical identity; startup may then reconnect a
    // stopped copy only after proving stored content and single-link files.
    if (state.placement !== undefined && !validPhysical(state.placement)) throw damaged();
    if (state.accountResets !== undefined) {
        if (!object(state.accountResets)) throw damaged();
        for (const [key, value] of Object.entries(state.accountResets)) {
            if (!HASH.test(key) || !object(value) || !UUID.test(value.accountId) || !UUID.test(value.resetId)
                || !integer(value.dataEpoch) || value.dataEpoch < 1 || !HASH.test(value.intentHash)
                || !['reset', 'purge', 'retire'].includes(value.mode) || !['accepted', 'complete'].includes(value.phase)
                || !object(value.result) || value.result.accountId !== value.accountId || value.result.dataEpoch !== value.dataEpoch + 1
                || value.contentHash !== undefined && !HASH.test(value.contentHash)
                || value.intentHash !== resetIntentHash(value)) throw damaged();
        }
    }
    if (state.transferRecovery !== undefined) {
        const value = state.transferRecovery;
        if (!object(value) || !HASH.test(value.token) || typeof value.backup !== 'string'
            || !integer(value.dataEpoch) || value.dataEpoch > state.dataEpoch || !Array.isArray(value.journals)) throw damaged();
        for (const journal of value.journals) {
            if (!object(journal) || !['characters', 'groups', 'chats', 'groupChats'].includes(journal.library)
                || typeof journal.relative !== 'string' || !journal.relative.startsWith(journal.library + '/')
                || journal.relative.split('/').some(part => !part || part === '.' || part === '..' || /[\\\0]/.test(part))
                || !journal.relative.endsWith(FILE_WRITE_RECOVERY_SUFFIX) || !HASH.test(journal.rawHash) || !validPhysical(journal.physical)) throw damaged();
        }
    }
    for (const [key, value] of Object.entries(state.resources)) {
        if (!UUID.test(key) || !object(value) || !UUID.test(value.accountId) || !integer(value.dataEpoch)
            || !['chat', 'character', 'group'].includes(value.kind) || !isStoredLocator(value.kind, value.locator)
            || !['live', 'deleted', 'replaced'].includes(value.status) || !integer(value.revision) || value.revision < 1
            || !object(value.head) || !HASH.test(value.head.rawHash) || !HASH.test(value.head.contentHash)
            || !validPhysical(value.head.physical)
            || (value.head.writeId !== null && !UUID.test(value.head.writeId))
             || (value.busySubmission !== null && !Object.hasOwn(state.submissions, value.busySubmission))) throw damaged();
    }
    for (const [key, value] of Object.entries(state.paths)) {
        if (!HASH.test(key) || !object(value) || !integer(value.generation)
            || (value.instanceId !== null && !Object.hasOwn(state.resources, value.instanceId))) throw damaged();
        const resource = state.resources[value.instanceId];
        // Retired paths keep their original account and epoch, not the current account's stamp.
        if (resource && key !== roleplayPathKey(resource, resource.kind, resource.locator)) throw damaged();
    }
    for (const [key, value] of Object.entries(state.submissions)) {
        if (!HASH.test(key) || !object(value) || !UUID.test(value.accountId) || !integer(value.dataEpoch)
            || !HASH.test(value.intentHash) || (value.jobId !== null && !UUID.test(value.jobId))
            || !Object.hasOwn(state.resources, value.targetInstanceId)
            || !['preparing', 'accepted', 'closed', 'void'].includes(value.state)
            || !integer(value.reservedReceiptBytes) || !object(value.effects)
            || (value.state === 'closed' && Object.keys(value.effects).length === 0)
             || (value.state === 'closed' && !validSubmissionResult(value.outcome))
             || (value.outcome !== undefined && value.outcome !== null && !validSubmissionResult(value.outcome))
             || (value.outcome?.kind === 'import' && !HASH.test(value.requestHash))) throw damaged();
        const target = state.resources[value.targetInstanceId];
        if (target.accountId !== value.accountId || target.dataEpoch !== value.dataEpoch
            || (value.outcome?.kind === 'group' && target.kind !== 'group')
            || (value.outcome?.kind === 'import' && target.kind !== 'chat')) throw damaged();
        for (const [effectKey, effect] of Object.entries(value.effects)) {
            if (effect.result?.kind === 'candidate') {
                if (!HASH.test(effectKey) || value.state !== 'closed' || !object(effect)
                    || effect.effectHash !== value.intentHash || effect.instanceId !== value.targetInstanceId
                    || effect.writeId !== null || !integer(effect.appliedRevision)
                    || !isDeepStrictEqual(effect.result, value.outcome) || effect.cleanup !== undefined) throw damaged();
                continue;
            }
            if (!HASH.test(effectKey) || !object(effect) || !HASH.test(effect.effectHash) || !UUID.test(effect.writeId)
                || !Object.hasOwn(state.resources, effect.instanceId) || !integer(effect.appliedRevision)
                 || (value.state === 'closed' && !validSubmissionResult(effect.result))
                 || (effect.result !== undefined && effect.result !== null && !validSubmissionResult(effect.result))) throw damaged();
            if (effect.instanceId !== value.targetInstanceId || effect.effectHash !== value.intentHash) throw damaged();
            if (effect.result && (effect.result.instanceId !== effect.instanceId || effect.result.revision !== effect.appliedRevision
                || effect.result.writeId !== effect.writeId || (value.outcome && !isDeepStrictEqual(effect.result, value.outcome)))) throw damaged();
            if (effect.cleanup !== undefined && (!validCleanup(effect.cleanup)
                || (effect.result?.kind === 'lifecycle' ? Object.keys(effect.cleanup.payloads).some(name => !LIFECYCLE_PAYLOAD.test(name))
                    : effect.result?.kind === 'import'
                        ? effect.result.outputs.some((output, index) => effect.cleanup.payloads[`import.chat.${index}.jsonl`] !== output.rawHash)
                        || (effect.result.group && effect.cleanup.payloads['import.group.after.json'] !== effect.result.group.rawHash)
                        : (effect.cleanup.payloads['group.after.json'] ?? effect.cleanup.payloads['chat.after.jsonl']) !== effect.result?.rawHash)
                || (effect.result?.kind === 'group') !== Object.hasOwn(effect.cleanup.payloads, 'group.after.json')
                || (effect.result.mode === 'create' && effect.cleanup.journal !== null))) throw damaged();
        }
    }
    if (state.pending !== null) {
        if (state.pending.kind === 'group-update') validateGroupTransaction(state.pending, state);
        else if (state.pending.kind === 'chat-import') validateImportTransaction(state.pending, state);
        else if (state.pending.kind === 'lifecycle') validateLifecycleTransaction(state.pending, state);
        else if (state.pending.kind === 'account-reset') validateResetTransaction(state.pending, state);
        else validateChatTransaction(state.pending, state);
    }
    return state;
}

/**
 * Hashing and validating a large account record costs hundreds of milliseconds and every
 * protected read repeats it, including once a second per open reply preview. The
 * result depends only on the account record bytes and the identity it is checked against,
 * so identical bytes already verified skip that work. Files are still read, their
 * physical checks still run and callers still get a freshly decoded state.
 */
const VERIFIED_STATE_LIMIT = 16;
const verifiedStates = new Map();

function verifiedStateKey(identity, stateFile) {
    return `${identity.owner}\0${identity.storageId}\0${stateFile.rawHash}`;
}

function rememberVerifiedState(identity, stateFile) {
    const key = verifiedStateKey(identity, stateFile);
    verifiedStates.delete(key);
    verifiedStates.set(key, true);
    if (verifiedStates.size > VERIFIED_STATE_LIMIT) verifiedStates.delete(verifiedStates.keys().next().value);
}

function load(scope, allowUninitialised = false) {
    const root = roleplayStoreDirectory(scope);
    const identityFile = readRoleplayFile(path.join(root, 'identity.json'), 4096);
    if (!identityFile && allowUninitialised && !readRoleplayFile(path.join(root, 'state.json'))) {
        throw roleplayError('ROLEPLAY_ACCOUNT_UNAVAILABLE', 'Protected storage has not been prepared for this account.', 503);
    }
    const identity = decodeJson(identityFile);
    if (!identity || identity.schema !== 1 || identity.owner !== scope.owner || !UUID.test(identity.storageId)
        || identity.phase !== 'ready') throw damaged();
    const stateFile = readRoleplayFile(path.join(root, 'state.json'));
    const saved = decodeJson(stateFile);
    if (!object(saved) || !HASH.test(saved.hash)) throw damaged();
    if (!verifiedStates.has(verifiedStateKey(identity, stateFile))) {
        if (roleplayHash(saved.state) !== saved.hash) throw damaged();
        validateState(saved.state, identity);
    }
    rememberVerifiedState(identity, stateFile);
    return { root, identity, identityFile, stateFile, state: saved.state };
}

function stamp(scope, state) {
    return { owner: scope.owner, directories: scope.directories, accountId: state.accountId, dataEpoch: state.dataEpoch };
}

function encodeState(identity, state) {
    validateState(state, identity);
    const saved = { hash: roleplayHash(state), state };
    const reserved = Object.values(state.submissions).reduce((sum, item) => sum + item.reservedReceiptBytes, state.pending?.reservedBytes ?? 0);
    if (!Number.isSafeInteger(reserved) || Buffer.byteLength(JSON.stringify(saved)) + reserved > ROLEPLAY_STORE_MAX_BYTES) {
        throw roleplayError('ROLEPLAY_STORE_FULL', 'Protected Roleplay evidence has no room for this change; existing records were retained.', 413);
    }
    return saved;
}

function save(root, identity, state, expected = null) {
    const written = writeJson(path.join(root, 'state.json'), encodeState(identity, state), expected);
    rememberVerifiedState(identity, written);
    return written;
}

function isCurrentResource(state, instanceId) {
    const resource = state.resources[instanceId];
    return resource?.accountId === state.accountId && resource?.dataEpoch === state.dataEpoch
        && state.paths[roleplayPathKey(state, resource.kind, resource.locator)]?.instanceId === instanceId;
}

function validateDependency(dependency, state) {
    if (!object(dependency) || !['character', 'group'].includes(dependency.kind)
        || !UUID.test(dependency.instanceId) || !integer(dependency.revision) || dependency.revision < 1
        || !HASH.test(dependency.contentHash)) throw damaged();
    const resource = state.resources[dependency.instanceId];
    if (!object(resource) || resource.kind !== dependency.kind || resource.status !== 'live'
        || !isCurrentResource(state, dependency.instanceId)
        || !integer(resource.revision) || resource.revision !== dependency.revision
        || !object(resource.head) || resource.head.contentHash !== dependency.contentHash
        || !isStoredLocator(dependency.kind, dependency.locator)
        || !isDeepStrictEqual(resource.locator, dependency.locator)) throw damaged();
}

function validateChatSource(pending, state) {
    const source = pending.source;
    if (!object(source) || source.accountId !== pending.accountId || source.dataEpoch !== pending.dataEpoch
        || !isStoredLocator('chat', source.locator) || !isDeepStrictEqual(source.locator, pending.locator)
        || !Array.isArray(source.dependencies)) throw damaged();
    for (const dependency of source.dependencies) validateDependency(dependency, state);
    if (new Set(source.dependencies.map(item => item.instanceId)).size !== source.dependencies.length
        || new Set(source.dependencies.map(item => roleplayHash([item.kind, item.locator]))).size !== source.dependencies.length) throw damaged();
    if (source.kind !== undefined) {
        if (source.kind !== 'storage' || source.dependencies.length !== 0 || source.groupId !== undefined
            || source.message !== undefined || source.range !== undefined) throw damaged();
    } else if (pending.locator.group) {
        if (!safeIdentifier(source.groupId)) throw damaged();
        const groups = source.dependencies.filter(item => item.kind === 'group');
        if (groups.length !== 1 || groups[0].locator.groupId !== source.groupId) throw damaged();
    } else if (source.groupId !== undefined || source.dependencies.length !== 1
        || source.dependencies[0].kind !== 'character' || source.dependencies[0].locator.avatar !== pending.locator.avatar) throw damaged();
    if (source.message !== undefined && !validMessageAnchor(source.message)) throw damaged();
    if (source.range !== undefined && !validRangeAnchor(source.range)) throw damaged();
    if (pending.mode === 'update') {
        if (!UUID.test(source.instanceId) || source.instanceId !== pending.instanceId
            || !integer(source.revision) || source.revision < 1 || !HASH.test(source.rawHash)) throw damaged();
        const resource = state.resources[source.instanceId];
        if (!object(resource) || resource.kind !== 'chat' || resource.status !== 'live'
            || !isCurrentResource(state, source.instanceId)
            || !object(resource.head) || !isDeepStrictEqual(resource.locator, source.locator)
            || resource.revision !== source.revision || resource.head.rawHash !== source.rawHash) throw damaged();
        const before = pending.before;
        if (!object(before) || before.revision !== resource.revision
            || before.rawHash !== resource.head.rawHash || before.contentHash !== resource.head.contentHash
            || !isDeepStrictEqual(before.physical, resource.head.physical)
            || before.writeId !== resource.head.writeId
            || !validIntegrity(before.integrity)) throw damaged();
        if (pending.changed ? pending.after.revision !== before.revision + 1 : pending.after.revision !== before.revision) throw damaged();
        if (pending.changed ? pending.after.writeId !== pending.id : pending.after.writeId !== before.writeId) throw damaged();
        if (pending.changed ? (pending.after.rawHash === before.rawHash || pending.after.contentHash === before.contentHash)
            : (pending.after.rawHash !== before.rawHash || pending.after.contentHash !== before.contentHash
                || pending.after.integrity !== before.integrity)) throw damaged();
    } else {
        if (source.instanceId !== undefined || source.revision !== undefined || source.rawHash !== undefined) throw damaged();
        if (pending.before !== null || !integer(pending.expectedVacancy)) throw damaged();
        if (pending.after.revision !== 1 || pending.changed !== true || pending.after.writeId !== pending.id) throw damaged();
        const vacancy = state.paths[roleplayPathKey(state, 'chat', pending.locator)];
        if (Object.hasOwn(state.resources, pending.instanceId) || vacancy?.instanceId
            || pending.expectedVacancy !== (vacancy?.generation ?? 0)) throw damaged();
    }
}

function validPendingMemory(memory, mode, locator) {
    if (memory === null) return true;
    const validFile = value => object(value) && HASH.test(value.rawHash) && validPhysical(value.physical);
    const validPair = value => object(value) && validFile(value.archive) && (value.guard === null || validFile(value.guard));
    if (!object(memory) || !['absent', 'existing', 'create'].includes(memory.kind)) return false;
    if (memory.kind === 'existing') return mode !== 'create' && validPair(memory.child);
    if (!isStoredLocator('chat', memory.parentLocator) || memory.parentLocator.group !== locator.group
        || memory.parentLocator.avatar !== locator.avatar || memory.parentLocator.chat === locator.chat) return false;
    if (memory.kind === 'absent') return memory.parent === null;
    return validPair(memory.parent) && UUID.test(memory.branchId) && HASH.test(memory.archiveHash)
        && HASH.test(memory.guardHash) && integer(memory.archiveBytes) && integer(memory.guardBytes)
        && memory.archiveBytes <= 256 * 1024 * 1024 && memory.guardBytes <= 256 * 1024 * 1024;
}

function validateChatTransaction(pending, state) {
    if (pending.schema !== 1 || pending.kind !== 'chat-write' || !UUID.test(pending.id)
        || pending.accountId !== state.accountId || pending.dataEpoch !== state.dataEpoch
        || !HASH.test(pending.operationKeyHash) || !HASH.test(pending.intentHash) || !UUID.test(pending.instanceId)
        || !['update', 'create'].includes(pending.mode) || !isStoredLocator('chat', pending.locator)
        || !['prepared', 'chat-applied', 'auxiliary'].includes(pending.phase) || typeof pending.changed !== 'boolean'
        || !integer(pending.reservedBytes) || pending.reservedBytes > ROLEPLAY_RECOVERY_RESERVE_BYTES
        || typeof pending.allowShrink !== 'boolean' || !validBackup(pending.backup) || !validAfter(pending.after)
        || (pending.force !== undefined && typeof pending.force !== 'boolean')
        || !object(pending.source)
        || (pending.appliedPhysical !== null && !validPhysical(pending.appliedPhysical))) throw damaged();
    validateChatSource(pending, state);
    if (pending.repair !== null && (!object(pending.repair) || !HASH.test(pending.repair.rawHash) || !validPhysical(pending.repair.physical))) throw damaged();
    if (pending.journal != null && (!object(pending.journal) || Object.keys(pending.journal).length !== 4
        || !HASH.test(pending.journal.rawHash) || !validPhysical(pending.journal.physical) || !HASH.test(pending.journal.nextHash)
        || pending.mode !== 'update' || pending.journal.originalHash !== pending.before.rawHash)) throw damaged();
    if (encodedBytes(pending) > PENDING_MAX_BYTES) throw damaged();
    if (!validPendingMemory(pending.memory, pending.mode, pending.locator)) throw damaged();
}

function validPhysical(value) {
    return object(value) && Object.keys(value).length === 3
        && ['dev', 'ino', 'birthtimeNs'].every(key => typeof value[key] === 'string' && /^\d{1,30}$/.test(value[key]));
}

function validateGroupTransaction(pending, state) {
    if (pending.schema !== 1 || pending.kind !== 'group-update' || !UUID.test(pending.id)
        || pending.accountId !== state.accountId || pending.dataEpoch !== state.dataEpoch
        || !HASH.test(pending.operationKeyHash) || !HASH.test(pending.intentHash) || !UUID.test(pending.instanceId)
        || !isStoredLocator('group', pending.locator) || !['prepared', 'group-applied'].includes(pending.phase)
        || typeof pending.changed !== 'boolean' || typeof pending.rawChanged !== 'boolean'
        || !integer(pending.reservedBytes) || pending.reservedBytes > ROLEPLAY_RECOVERY_RESERVE_BYTES
        || (pending.appliedPhysical !== null && !validPhysical(pending.appliedPhysical))
        || !object(pending.source) || pending.source.instanceId !== pending.instanceId
        || !integer(pending.source.revision) || pending.source.revision < 1 || !HASH.test(pending.source.rawHash)
        || !object(pending.before) || !integer(pending.before.revision) || pending.before.revision !== pending.source.revision
        || pending.before.rawHash !== pending.source.rawHash || !HASH.test(pending.before.contentHash)
        || !validPhysical(pending.before.physical)
        || (pending.before.writeId !== null && !UUID.test(pending.before.writeId))
        || !object(pending.after) || !HASH.test(pending.after.rawHash) || !HASH.test(pending.after.contentHash)
        || pending.after.payload !== 'group.after.json' || !integer(pending.after.byteLength)
        || pending.after.byteLength > 64 * 1024 * 1024
        || pending.after.revision !== pending.before.revision + Number(pending.changed)
        || pending.after.writeId !== (pending.rawChanged ? pending.id : pending.before.writeId)
        || pending.rawChanged !== (pending.after.rawHash !== pending.before.rawHash)
        || pending.changed !== (pending.after.contentHash !== pending.before.contentHash)
        || encodedBytes(pending) > PENDING_MAX_BYTES) throw damaged();
    const resource = state.resources[pending.instanceId];
    if (!resource || resource.kind !== 'group' || resource.status !== 'live'
        || resource.accountId !== state.accountId || resource.dataEpoch !== state.dataEpoch
        || !isDeepStrictEqual(resource.locator, pending.locator) || resource.revision !== pending.before.revision
        || !isDeepStrictEqual(resource.head, { rawHash: pending.before.rawHash, contentHash: pending.before.contentHash,
            physical: pending.before.physical, writeId: pending.before.writeId })
        || state.paths[roleplayPathKey(state, 'group', pending.locator)]?.instanceId !== pending.instanceId) throw damaged();
}

const LIFECYCLE_ACTION = /^[a-z][a-z-]{0,63}$/;
const LIFECYCLE_PAYLOAD = /^lifecycle\.\d+\.bin$/;
// ponytail: whole-entity deletes are one transaction; a pending record past 2 MiB is refused before any effect.
export const ROLEPLAY_LIFECYCLE_MAX_STEPS = 4096;
const LIFECYCLE_PENDING_MAX_BYTES = 2 * 1024 * 1024;
const LIFECYCLE_STEP_KEYS = {
    delete: ['op', 'kind', 'locator', 'instanceId', 'before'],
    move: ['op', 'kind', 'locator', 'instanceId', 'before', 'destination', 'destinationVacancy'],
    discard: ['op', 'kind', 'locator', 'before'],
    create: ['op', 'kind', 'locator', 'instanceId', 'expectedVacancy', 'after', 'physical'],
    update: ['op', 'kind', 'locator', 'instanceId', 'before', 'after', 'physical'],
};
const DATE_ADDED_ENTITIES = ['characters', 'groups'];

function validLifecycleTask(task) {
    if (!object(task)) return false;
    if (['chat-memory-remove', 'chat-recovery-clear', 'studio-remove'].includes(task.task)) return Object.keys(task).length === 2 && isStoredLocator('chat', task.locator);
    if (task.task === 'date-added-remove') return Object.keys(task).length === 3 && DATE_ADDED_ENTITIES.includes(task.entity) && safeIdentifier(task.id);
    if (task.task === 'date-added-create') {
        return Object.keys(task).length === 4 && DATE_ADDED_ENTITIES.includes(task.entity) && safeIdentifier(task.id) && integer(task.time);
    }
    if (task.task === 'source-memory-remove') {
        return Object.keys(task).length === 4 && validRoleplayAvatar(task.avatar) && typeof task.world === 'string' && task.world.length <= 256
            && typeof task.deleteChats === 'boolean';
    }
    if (task.task === 'character-memory-rename') {
        return Object.keys(task).length === 3 && validRoleplayAvatar(task.from) && validRoleplayAvatar(task.to);
    }
    if (task.task === 'chat-folder-move') return Object.keys(task).length === 3 && validRoleplayAvatar(task.from) && validRoleplayAvatar(task.to);
    if (task.task === 'chat-folder-remove') return Object.keys(task).length === 2 && validRoleplayAvatar(task.avatar);
    if (task.task === 'loose-card-remove') return Object.keys(task).length === 3 && validRoleplayAvatar(task.avatar) && validPhysical(task.physical);
    return ['chat-memory-rename', 'studio-rename'].includes(task.task) && Object.keys(task).length === 3
        && isStoredLocator('chat', task.from) && isStoredLocator('chat', task.to);
}

function validLifecycleBefore(before, tracked) {
    if (!tracked) return object(before) && Object.keys(before).length === 2 && HASH.test(before.rawHash) && validPhysical(before.physical);
    return object(before) && Object.keys(before).length === 5 && integer(before.revision) && before.revision >= 1
        && HASH.test(before.rawHash) && HASH.test(before.contentHash) && validPhysical(before.physical)
        && (before.writeId === null || UUID.test(before.writeId));
}

function validLifecycleAfter(after, revision) {
    return object(after) && Object.keys(after).length === 5 && after.revision === revision && HASH.test(after.rawHash)
        && HASH.test(after.contentHash) && integer(after.byteLength) && LIFECYCLE_PAYLOAD.test(after.payload);
}

function validateLifecycleTransaction(pending, state) {
    if (pending.schema !== 1 || !UUID.test(pending.id) || pending.accountId !== state.accountId || pending.dataEpoch !== state.dataEpoch
        || !HASH.test(pending.operationKeyHash) || !HASH.test(pending.intentHash) || !LIFECYCLE_ACTION.test(pending.action)
        || !['prepared', 'files-applied'].includes(pending.phase)
        || !integer(pending.reservedBytes) || pending.reservedBytes > ROLEPLAY_RECOVERY_RESERVE_BYTES
        || !Array.isArray(pending.steps) || pending.steps.length < 1 || pending.steps.length > ROLEPLAY_LIFECYCLE_MAX_STEPS
        || !pending.steps.some(step => step?.op !== 'discard')
        || !Array.isArray(pending.auxiliary) || pending.auxiliary.length > 2 * ROLEPLAY_LIFECYCLE_MAX_STEPS
        || !pending.auxiliary.every(validLifecycleTask)
        || pending.auxiliary.some(task => task.task === 'loose-card-remove'
            && (state.paths[roleplayPathKey(state, 'character', { avatar: task.avatar })]?.instanceId
                || Object.values(state.resources).some(resource => resource.accountId === state.accountId
                    && resource.dataEpoch === state.dataEpoch && isDeepStrictEqual(resource.head.physical, task.physical))))
        || encodedBytes(pending) > LIFECYCLE_PENDING_MAX_BYTES) throw damaged();
    const keys = new Set();
    const instances = new Set();
    const payloads = new Set();
    const physicals = new Set(Object.values(state.resources).map(resource => JSON.stringify(resource.head.physical)));
    for (const step of pending.steps) {
        const expected = LIFECYCLE_STEP_KEYS[step?.op];
        if (!object(step) || !expected || Object.keys(step).length !== expected.length || !expected.every(key => Object.hasOwn(step, key))
            || !['chat', 'character', 'group'].includes(step.kind) || !isStoredLocator(step.kind, step.locator)) throw damaged();
        const key = roleplayPathKey(state, step.kind, step.locator);
        if (keys.has(key)) throw damaged();
        keys.add(key);
        if (step.op === 'discard') {
            if (!validLifecycleBefore(step.before, false) || state.paths[key]?.instanceId
                || physicals.has(JSON.stringify(step.before.physical))) throw damaged();
            continue;
        }
        if (!UUID.test(step.instanceId) || instances.has(step.instanceId)) throw damaged();
        instances.add(step.instanceId);
        if (step.op === 'create' || step.op === 'update') {
            if (step.kind === 'chat' || !validLifecycleAfter(step.after, step.op === 'create' ? 1 : step.before?.revision + 1)
                || payloads.has(step.after.payload) || (step.physical !== null && !validPhysical(step.physical))) throw damaged();
            payloads.add(step.after.payload);
        }
        if (step.op === 'create') {
            if (Object.hasOwn(state.resources, step.instanceId) || state.paths[key]?.instanceId
                || (state.paths[key]?.generation ?? 0) !== step.expectedVacancy || !integer(step.expectedVacancy)) throw damaged();
            continue;
        }
        const { before } = step;
        const resource = state.resources[step.instanceId];
        if (!validLifecycleBefore(before, true)
            || !resource || resource.kind !== step.kind || resource.status !== 'live'
            || resource.accountId !== state.accountId || resource.dataEpoch !== state.dataEpoch
            || !isDeepStrictEqual(resource.locator, step.locator) || resource.revision !== before.revision
            || !isDeepStrictEqual(resource.head, { rawHash: before.rawHash, contentHash: before.contentHash,
                physical: before.physical, writeId: before.writeId })
            || state.paths[key]?.instanceId !== step.instanceId) throw damaged();
        if (step.op !== 'move') continue;
        if (!isStoredLocator(step.kind, step.destination) || isDeepStrictEqual(step.destination, step.locator)
            || (step.kind === 'chat' && step.destination.group !== step.locator.group)
            || !integer(step.destinationVacancy)) throw damaged();
        const destinationKey = roleplayPathKey(state, step.kind, step.destination);
        if (state.paths[destinationKey]?.instanceId || (state.paths[destinationKey]?.generation ?? 0) !== step.destinationVacancy
            || keys.has(destinationKey)) throw damaged();
        keys.add(destinationKey);
    }
}

export function roleplayImportPlan(pending) {
    return { target: pending.target, timestamp: pending.timestamp,
        ...(pending.newCharacter ? { newCharacter: { locator: pending.newCharacter.locator, instanceId: pending.newCharacter.instanceId,
            expectedVacancy: pending.newCharacter.expectedVacancy, after: pending.newCharacter.after } } : {}),
        outputs: pending.outputs.map(({ locator, instanceId, expectedVacancy, after, memory, memoryPayloads }) =>
            ({ locator, instanceId, expectedVacancy, after, memory, memoryPayloads })),
        group: pending.group && { locator: pending.group.locator, instanceId: pending.group.instanceId,
            before: pending.group.before, after: pending.group.after } };
}

function validateImportTransaction(pending, state) {
    if (pending.schema !== 1 || pending.kind !== 'chat-import' || !UUID.test(pending.id)
        || pending.accountId !== state.accountId || pending.dataEpoch !== state.dataEpoch
        || !HASH.test(pending.operationKeyHash) || !HASH.test(pending.requestHash) || !HASH.test(pending.planHash)
        || !object(pending.target) || typeof pending.target.group !== 'boolean'
        || (pending.target.group ? !isStoredLocator('group', { groupId: pending.target.groupId })
            : !validRoleplayAvatar(pending.target.avatar) || !object(pending.target.character)
                || !HASH.test(pending.target.character.rawHash) || !validPhysical(pending.target.character.physical))
        || !integer(pending.timestamp) || !['prepared', 'publishing', 'linking', 'linked'].includes(pending.phase)
        || !Array.isArray(pending.outputs) || pending.outputs.length < 1 || pending.outputs.length > ROLEPLAY_IMPORT_MAX_OUTPUTS
        || !integer(pending.reservedBytes) || pending.reservedBytes > ROLEPLAY_RECOVERY_RESERVE_BYTES
        || (pending.group !== null) !== pending.target.group) throw damaged();
    const names = new Set();
    const instances = new Set();
    if (pending.newCharacter !== undefined) {
        const card = pending.newCharacter;
        if (!object(card) || pending.target.group || !isStoredLocator('character', card.locator)
            || card.locator.avatar === pending.target.avatar || !UUID.test(card.instanceId)
            || card.expectedVacancy !== 0 || state.resources[card.instanceId]
            || state.paths[roleplayPathKey(state, 'character', card.locator)]
            || (card.physical !== null && !validPhysical(card.physical))
            || !object(card.after) || card.after.revision !== 1 || !HASH.test(card.after.rawHash) || !HASH.test(card.after.contentHash)
            || !integer(card.after.byteLength) || card.after.byteLength > 64 * 1024 * 1024
            || card.after.payload !== 'import.character.png') throw damaged();
        instances.add(card.instanceId);
    }
    for (const [index, output] of pending.outputs.entries()) {
        if (!object(output) || !isStoredLocator('chat', output.locator) || output.locator.group !== pending.target.group
            || (!pending.target.group && output.locator.avatar !== (pending.newCharacter?.locator.avatar ?? pending.target.avatar))
            || (pending.newCharacter && (output.memory !== null || !Array.isArray(output.memoryPayloads) || output.memoryPayloads.length !== 0))
            || !UUID.test(output.instanceId) || !integer(output.expectedVacancy)
            || (output.physical !== null && !validPhysical(output.physical)) || typeof output.memoryDone !== 'boolean'
            || (output.memoryDone && output.physical === null)
            || !object(output.after) || output.after.revision !== 1 || !HASH.test(output.after.rawHash)
            || !HASH.test(output.after.contentHash) || typeof output.after.integrity !== 'string'
            || !UUID.test(output.after.writeId) || !integer(output.after.byteLength)
            || output.after.byteLength > 64 * 1024 * 1024 || output.after.payload !== `import.chat.${index}.jsonl`
            || !Array.isArray(output.memoryPayloads) || output.memoryPayloads.length > 2
            || output.memoryPayloads.some(item => !object(item) || !['archive', 'guard'].includes(item.kind)
                || !HASH.test(item.hash) || !integer(item.bytes) || item.bytes > 256 * 1024 * 1024)
            || !validPendingMemory(output.memory, 'create', output.locator)
            || (output.memory?.kind === 'create'
                ? output.memoryPayloads.length !== 2
                    || output.memoryPayloads.find(item => item.kind === 'archive')?.hash !== output.memory.archiveHash
                    || output.memoryPayloads.find(item => item.kind === 'archive')?.bytes !== output.memory.archiveBytes
                    || output.memoryPayloads.find(item => item.kind === 'guard')?.hash !== output.memory.guardHash
                    || output.memoryPayloads.find(item => item.kind === 'guard')?.bytes !== output.memory.guardBytes
                : output.memoryPayloads.length !== 0)
            || names.has(output.locator.chat) || instances.has(output.instanceId)
            || state.resources[output.instanceId]
            || state.paths[roleplayPathKey(state, 'chat', output.locator)]?.instanceId
            || (state.paths[roleplayPathKey(state, 'chat', output.locator)]?.generation ?? 0) !== output.expectedVacancy) throw damaged();
        names.add(output.locator.chat);
        instances.add(output.instanceId);
    }
    if (pending.group) {
        const group = pending.group;
        const resource = state.resources[group.instanceId];
        if (!object(group) || !isStoredLocator('group', group.locator) || group.locator.groupId !== pending.target.groupId
            || !UUID.test(group.instanceId) || !object(group.before) || !validPhysical(group.before.physical)
            || !HASH.test(group.before.rawHash) || !HASH.test(group.before.contentHash)
            || !integer(group.before.revision) || group.before.revision < 1
            || (group.before.writeId !== null && !UUID.test(group.before.writeId))
            || !object(group.after) || !HASH.test(group.after.rawHash) || !HASH.test(group.after.contentHash)
            || group.after.revision !== group.before.revision + 1 || group.after.writeId !== pending.id
            || group.after.payload !== 'import.group.after.json' || !integer(group.after.byteLength)
            || group.after.byteLength > 64 * 1024 * 1024
            || (group.appliedPhysical !== null && !validPhysical(group.appliedPhysical))
            || !resource || resource.kind !== 'group' || resource.status !== 'live'
            || resource.revision !== group.before.revision
            || !isDeepStrictEqual(resource.locator, group.locator)
            || !isDeepStrictEqual(resource.head, { rawHash: group.before.rawHash, contentHash: group.before.contentHash,
                physical: group.before.physical, writeId: group.before.writeId })) throw damaged();
    }
    if (roleplayHash(roleplayImportPlan(pending)) !== pending.planHash || encodedBytes(pending) > PENDING_MAX_BYTES) throw damaged();
}

export function largestRoleplayJournal(pending) {
    return pending?.mode === 'update' ? { rawHash: 'f'.repeat(64), physical: ROLEPLAY_LARGEST_PHYSICAL,
        originalHash: pending.before.rawHash, nextHash: 'f'.repeat(64) } : null;
}

/** Leave emergency capacity for bounded reconciliation rather than evicting older evidence. */
/**
 * An admitted job holds its reservation until it writes. A job that was
 * cancelled, or that has left the job log, can never write, so its room is
 * returned and the receipt stays as void evidence. Failed and interrupted jobs
 * can still be retried, so they keep theirs until the job log prunes them.
 * Returns the released receipt keys; the caller's next save persists them.
 */
export function releaseUnwritableRoleplayReservations(lease) {
    const { state, scope } = roleplayLease(lease);
    const releasable = [];
    try {
        for (const [key, receipt] of Object.entries(state.submissions)) {
            if (receipt?.state !== 'accepted' || typeof receipt.jobId !== 'string' || !(receipt.reservedReceiptBytes > 0)) continue;
            const job = getJob(scope.directories, receipt.jobId);
            if (job && !(job.state === 'cancelled' && job.cancellation?.requested)) continue;
            releasable.push(key);
        }
    } catch (error) {
        // An unreadable job log proves nothing about its jobs; keep every reservation.
        console.warn('[Roleplay] Could not check admitted jobs for released space:', error.message);
        return [];
    }
    for (const key of releasable) {
        state.submissions[key].state = 'void';
        state.submissions[key].reservedReceiptBytes = 0;
    }
    return releasable;
}

export function assertRoleplayTransactionCapacity(lease, pending, finalState) {
    const { state, identity } = roleplayLease(lease);
    // Every write first returns room held by replies that can never save, so
    // stopped replies cannot fill the store for browser saves, imports or renames.
    for (const key of releaseUnwritableRoleplayReservations(lease)) {
        const planned = finalState?.submissions?.[key];
        if (planned && planned !== state.submissions[key] && planned.jobId === state.submissions[key].jobId) {
            planned.state = 'void';
            planned.reservedReceiptBytes = 0;
        }
    }
    // Reserve the largest recovery progress record before staging or publishing any content.
    const progress = pending && { ...state, pending: pending.kind === 'chat-import'
        ? { ...pending, phase: 'linked', outputs: pending.outputs.map(output => ({ ...output, physical: ROLEPLAY_LARGEST_PHYSICAL, memoryDone: true })),
            ...(pending.newCharacter ? { newCharacter: { ...pending.newCharacter, physical: ROLEPLAY_LARGEST_PHYSICAL } } : {}),
            group: pending.group && { ...pending.group, appliedPhysical: ROLEPLAY_LARGEST_PHYSICAL } }
        : pending.kind === 'group-update'
            ? { ...pending, phase: 'group-applied', appliedPhysical: ROLEPLAY_LARGEST_PHYSICAL }
            : pending.kind === 'lifecycle' ? { ...pending, phase: 'files-applied', steps: pending.steps.map(step =>
                Object.hasOwn(step, 'physical') ? { ...step, physical: ROLEPLAY_LARGEST_PHYSICAL } : step) } : { ...pending, phase: 'chat-applied', appliedPhysical: ROLEPLAY_LARGEST_PHYSICAL,
                repair: { rawHash: pending.after.rawHash, physical: ROLEPLAY_LARGEST_PHYSICAL }, journal: largestRoleplayJournal(pending) } };
    for (const candidate of [{ ...state, pending }, progress, finalState].filter(Boolean)) {
        if (candidate.pending && encodedBytes(candidate.pending)
            > (candidate.pending.kind === 'lifecycle' ? LIFECYCLE_PENDING_MAX_BYTES : PENDING_MAX_BYTES)) {
            throw roleplayError('ROLEPLAY_STORE_FULL', 'Protected Roleplay evidence has no room for the complete transaction.', 413);
        }
        validateState(candidate, identity);
        const reserved = Object.values(candidate.submissions).reduce((sum, item) => sum + item.reservedReceiptBytes, candidate.pending?.reservedBytes ?? 0);
        const size = Buffer.byteLength(JSON.stringify({ hash: roleplayHash(candidate), state: candidate }));
        if (size + reserved > ROLEPLAY_STORE_MAX_BYTES - ROLEPLAY_RECOVERY_RESERVE_BYTES) {
            throw roleplayError('ROLEPLAY_STORE_FULL', 'Protected Roleplay evidence has no room for another transaction.', 413);
        }
    }
}

export function roleplayPayloadDirectory(lease, transactionId) {
    const { root } = roleplayLease(lease);
    if (!UUID.test(transactionId)) throw damaged();
    const filename = path.join(root, 'pending', transactionId);
    directory(filename, false, true);
    return filename;
}

function payloadPath(lease, transactionId, name) {
    if (!['chat.after.jsonl', 'chat.corrupt.jsonl', 'group.after.json', 'memory.archive.json', 'memory.guard.json'].includes(name)
        && !/^import\.chat\.\d+\.jsonl$|^import\.memory\.\d+\.(?:archive|guard)\.json$|^import\.group\.after\.json$|^import\.character\.png$/.test(name)
        && !LIFECYCLE_PAYLOAD.test(name)) throw damaged();
    return path.join(roleplayPayloadDirectory(lease, transactionId), name);
}

export function readRoleplayPayload(lease, transactionId, name, expectedHash, limit = 64 * 1024 * 1024) {
    const filename = payloadPath(lease, transactionId, name);
    const file = readRoleplayFile(filename, limit, { flush: true });
    if (!file || file.rawHash !== expectedHash) throw damaged();
    const payload = { ...file, filename };
    observedStats.set(payload, observedStats.get(file));
    return payload;
}

/**
 * Durably stages `bytes` and reads them back, flushed and verified. `rawHash` is their SHA-256 when the caller
 * already has it. `readBack: false` is only for a caller that itself reads the payload back through
 * `readRoleplayPayload` before anything depends on it; the write is still flushed, and so is an earlier attempt's file.
 */
export function stageRoleplayPayload(lease, transactionId, name, bytes, limit = 64 * 1024 * 1024, { rawHash = null, readBack = true } = {}) {
    const filename = payloadPath(lease, transactionId, name);
    if (!Buffer.isBuffer(bytes) || bytes.length > limit) throw roleplayError('ROLEPLAY_INVALID', 'Invalid prepared Roleplay payload.', 413);
    createRoleplayDirectory(path.dirname(filename), roleplayLease(lease).root);
    const existing = readBack ? readRoleplayFile(filename, limit) : inspectRoleplayFile(filename, limit, { flush: true });
    const hash = rawHash ?? crypto.createHash('sha256').update(bytes).digest('hex');
    if (existing && existing.rawHash !== hash) throw damaged();
    if (!existing) tryWriteFileSync(filename, bytes, { mode: 0o600 }, { expectedFileAbsent: true, durable: true, preserveOnCreateError: true });
    return readBack ? readRoleplayPayload(lease, transactionId, name, hash, limit) : null;
}

function locked(scope, operation, initialise = false) {
    const root = initialise ? prepareDirectory(scope) : roleplayStoreDirectory(scope);
    if (!initialise && !directory(root, false, true)) {
        throw roleplayError('ROLEPLAY_ACCOUNT_UNAVAILABLE', 'Protected storage has not been prepared for this account.', 503);
    }
    const release = acquireChatFileLock(path.join(root, 'state.json'));
    let result;
    try { result = operation(root); } catch (failure) {
        try { release(); } catch (cause) {
            if (failure !== null && ['object', 'function'].includes(typeof failure)) failedAccountLockCleanups.add(failure);
            console.warn('Roleplay account lock cleanup also failed:', cause?.code || cause?.name);
        }
        throw failure;
    }
    try { release(); } catch (cause) {
        throw Object.assign(roleplayError('ROLEPLAY_STORE_UNCERTAIN', 'Reconcile the Roleplay operation after account lock cleanup failed.'),
            { cause, roleplayWriteUncertain: true });
    }
    return result;
}

/** Explicit startup bootstrap only; receipt reads never create an empty account record. */
export function initialiseRoleplayAccount(scope) {
    const result = locked(scope, root => {
        const markerPath = path.join(root, 'identity.json');
        let markerFile = readRoleplayFile(markerPath, 4096);
        let marker = decodeJson(markerFile);
        if (marker?.phase === 'ready') {
            const loaded = load(scope);
            assertSameFile(readRoleplayFile(markerPath, 4096, { flush: true }), loaded.identityFile);
            assertSameFile(readRoleplayFile(path.join(root, 'state.json'), ROLEPLAY_STORE_MAX_BYTES, { flush: true }), loaded.stateFile);
            return stamp(scope, loaded.state);
        }
        if (marker === undefined) {
            const lockOwner = path.basename(getChatFileLockPath(path.join(root, 'state.json'))) + '.owner';
            if (fs.readdirSync(root).some(name => name !== 'state.json' && name !== lockOwner && !name.endsWith('.lock'))
                || fs.existsSync(path.join(root, 'state.json'))) throw damaged();
            marker = { schema: 1, owner: scope.owner, storageId: crypto.randomUUID(), initialAccountId: crypto.randomUUID(), phase: 'initialising' };
            markerFile = writeJson(markerPath, marker);
        }
        if (!object(marker) || marker.schema !== 1 || marker.owner !== scope.owner || !UUID.test(marker.storageId)
            || !UUID.test(marker.initialAccountId) || marker.phase !== 'initialising') throw damaged();
        assertSameFile(readRoleplayFile(markerPath, 4096, { flush: true }), markerFile);
        const existing = decodeJson(readRoleplayFile(path.join(root, 'state.json')));
        if (existing !== undefined) {
            if (!object(existing) || existing.hash !== roleplayHash(existing.state) || existing.state.accountId !== marker.initialAccountId
                || existing.state.revision !== 0) throw damaged();
            validateState(existing.state, marker);
            const confirmed = decodeJson(readRoleplayFile(path.join(root, 'state.json'), ROLEPLAY_STORE_MAX_BYTES, { flush: true }));
            if (!isDeepStrictEqual(confirmed, existing)) throw damaged();
        } else {
            save(root, marker, { schema: 1, owner: scope.owner, storageId: marker.storageId, accountId: marker.initialAccountId,
                dataEpoch: 1, revision: 0, status: 'ready', paths: {}, resources: {}, submissions: {}, pending: null });
        }
        writeJson(markerPath, { ...marker, phase: 'ready' }, markerFile);
        return stamp(scope, load(scope).state);
    }, true);
    observedAccounts.set(path.resolve(scope.directories.root), { ...scope, accountId: result.accountId, dataEpoch: result.dataEpoch });
    return result;
}

const RESET_KEYS = ['schema', 'kind', 'id', 'mode', 'dataEpoch', 'phase'];
function resetIntentHash({ accountId, dataEpoch, mode, contentHash }) {
    return roleplayHash({ accountId, dataEpoch, mode, ...(contentHash ? { contentHash } : {}) });
}
const resetContentHelpers = () => ({ readFile: readRoleplayFile, createDirectory: createRoleplayDirectory,
    error: message => roleplayError('ROLEPLAY_RESET_CONTENT', message, 409) });

/** Freeze the account's replacement defaults before accepting its reset. */
export function prepareRoleplayResetContent(base, expected, content) {
    return withRoleplayAccount(base, expected, () => saveResetContent(roleplayStoreDirectory(base), content, resetContentHelpers()));
}

function validateResetTransaction(pending, state) {
    const keyed = Object.hasOwn(pending, 'operationKeyHash');
    if (Object.keys(pending).length !== RESET_KEYS.length + Number(keyed) || RESET_KEYS.some(name => !Object.hasOwn(pending, name))
        || pending.schema !== 1 || !UUID.test(pending.id) || !['reset', 'purge', 'retire'].includes(pending.mode)
        || pending.dataEpoch !== state.dataEpoch + 1 || pending.phase !== 'prepared' || state.status !== 'maintenance') throw damaged();
    if (keyed) {
        const receipt = state.accountResets?.[pending.operationKeyHash];
        if (!HASH.test(pending.operationKeyHash) || !receipt || receipt.phase !== 'accepted' || receipt.resetId !== pending.id
            || receipt.accountId !== state.accountId || receipt.dataEpoch !== state.dataEpoch || receipt.mode !== pending.mode) throw damaged();
    }
}

function finishAccountReset(scope, root, identity, state, stateFile) {
    const { pending } = state;
    const contentHash = pending.operationKeyHash && state.accountResets[pending.operationKeyHash].contentHash;
    const content = contentHash ? loadResetContent(root, contentHash, resetContentHelpers()) : null;
    const resources = Object.fromEntries(Object.entries(state.resources)
        .map(([id, resource]) => [id, resource.status === 'live' ? { ...resource, status: 'deleted' } : resource]));
    const submissions = Object.fromEntries(Object.entries(state.submissions).map(([id, receipt]) =>
        [id, ['preparing', 'accepted'].includes(receipt.state) ? { ...receipt, state: 'void', reservedReceiptBytes: 0 } : receipt]));
    const next = { ...state, revision: state.revision + 1, dataEpoch: pending.dataEpoch,
        status: pending.mode === 'reset' ? 'ready' : 'deleted', paths: {}, resources, submissions, pending: null };
    if (pending.operationKeyHash) next.accountResets = { ...state.accountResets,
        [pending.operationKeyHash]: { ...state.accountResets[pending.operationKeyHash], phase: 'complete' } };
    // Check room for completion before removing any data. Reset evidence is never evicted.
    encodeState(identity, next);
    preserveMeowerReceipts(scope, root, state, { readFile: readRoleplayFile, createDirectory: createRoleplayDirectory });
    // Old jobs and artefacts stay beside the account record; late callbacks then find neither their job nor their epoch.
    retireJobStore(scope.directories, path.join(root, 'retired', `${state.dataEpoch}-${pending.id}`, 'jobs'));
    const userRoot = scope.directories.root;
    // 'retire' (user deleted without purge) keeps the files; they start new identities if the name is created again.
    for (const name of pending.mode !== 'retire' && fs.existsSync(userRoot) ? fs.readdirSync(userRoot) : []) {
        if (name !== 'jobs') fs.rmSync(path.join(userRoot, name), { recursive: true, force: true });
    }
    if (content) installResetContent(userRoot, content, resetContentHelpers());
    // ponytail: a purge leaves the empty jobs lock folder; account recreation reuses it.
    save(root, identity, next, stateFile);
    const key = path.resolve(userRoot);
    if (next.status === 'ready') observedAccounts.set(key, stamp(scope, next));
    else observedAccounts.delete(key);
    return stamp(scope, next);
}

/**
 * Replace the account's saved data with a new data epoch ('reset'), or retire the account with ('purge') or without ('retire') its files.
 * The maintenance record is durable before any file is touched; receipts are kept.
 */
export function resetRoleplayAccount(base, expected, mode, { operationKey, contentHash } = {}) {
    if (!['reset', 'purge', 'retire'].includes(mode)) throw new TypeError('Unknown account reset mode.');
    const keyed = operationKey !== undefined;
    if (contentHash !== undefined && (!keyed || mode !== 'reset' || !HASH.test(contentHash))) {
        throw roleplayError('ROLEPLAY_INTENT_CONFLICT', 'Replacement defaults require a keyed account reset.');
    }
    if (keyed && (typeof operationKey !== 'string' || !operationKey || operationKey.length > 200 || !expected)) {
        throw roleplayError('ROLEPLAY_INTENT_CONFLICT', 'A reset operation key and captured account identity are required.');
    }
    return locked(base, root => {
        const loaded = load(base);
        let { state, stateFile } = loaded;
        const key = keyed ? roleplayHash([expected.accountId, 'account-reset', operationKey]) : null;
        const intentHash = keyed ? resetIntentHash({ accountId: expected.accountId, dataEpoch: expected.dataEpoch, mode, contentHash }) : null;
        const prior = key ? state.accountResets?.[key] : null;
        if (keyed && state.accountId !== expected.accountId) throw roleplayError('ROLEPLAY_ACCOUNT_CHANGED', 'The account was replaced.');
        if (prior && prior.intentHash !== intentHash) throw roleplayError('ROLEPLAY_INTENT_CONFLICT', 'This reset key already names different work.');
        if (prior?.phase === 'complete') return { ...base, ...prior.result };
        if (expected) assertAccountIdentity(expected, state);
        if (state.pending?.kind === 'account-reset') {
            if (state.pending.mode !== mode || keyed && state.pending.operationKeyHash !== key) {
                throw roleplayError('ROLEPLAY_INTENT_CONFLICT', 'A different account reset is already in progress.');
            }
        } else {
            if (mode !== 'reset' && state.status === 'deleted') return stamp(base, state);
            assertRoleplayAccountCurrent(stamp(base, state), state);
            if (state.pending) throw roleplayError('ROLEPLAY_RECOVERY_REQUIRED', 'An earlier Roleplay operation must settle first.');
            if (contentHash) loadResetContent(root, contentHash, resetContentHelpers());
            state = { ...state, revision: state.revision + 1, status: 'maintenance',
                pending: { schema: 1, kind: 'account-reset', id: crypto.randomUUID(), mode, dataEpoch: state.dataEpoch + 1, phase: 'prepared',
                    ...(keyed ? { operationKeyHash: key } : {}) } };
            if (keyed) state.accountResets = { ...state.accountResets, [key]: {
                accountId: state.accountId, dataEpoch: state.dataEpoch, resetId: state.pending.id, mode, intentHash, phase: 'accepted',
                ...(contentHash ? { contentHash } : {}),
                result: { accountId: state.accountId, dataEpoch: state.dataEpoch + 1 },
            } };
            stateFile = save(root, loaded.identity, state, stateFile);
        }
        return finishAccountReset(base, root, loaded.identity, state, stateFile);
    });
}

/** Read a reset receipt across data epochs without starting or repeating the reset. */
export function readRoleplayAccountReset(base, expected, operationKey) {
    if (!expected || typeof operationKey !== 'string' || !operationKey || operationKey.length > 200) {
        throw roleplayError('ROLEPLAY_INTENT_CONFLICT', 'A reset operation key and captured account identity are required.');
    }
    return locked(base, () => {
        const { state } = load(base);
        if (state.accountId !== expected.accountId) throw roleplayError('ROLEPLAY_ACCOUNT_CHANGED', 'The account was replaced.');
        const receipt = state.accountResets?.[roleplayHash([expected.accountId, 'account-reset', operationKey])];
        if (receipt && receipt.dataEpoch !== expected.dataEpoch) throw roleplayError('ROLEPLAY_INTENT_CONFLICT', 'The reset belongs to different saved data.');
        return receipt ? structuredClone(receipt) : null;
    });
}

export function readRoleplayAccountResetLocked(lease, expected, operationKey) {
    const { state } = roleplayLease(lease);
    if (!expected || state.accountId !== expected.accountId) throw roleplayError('ROLEPLAY_ACCOUNT_CHANGED', 'The account was replaced.');
    if (typeof operationKey !== 'string' || !operationKey || operationKey.length > 200) throw roleplayError('ROLEPLAY_INTENT_CONFLICT', 'A reset operation key is required.');
    const receipt = state.accountResets?.[roleplayHash([expected.accountId, 'account-reset', operationKey])];
    if (receipt && receipt.dataEpoch !== expected.dataEpoch) throw roleplayError('ROLEPLAY_INTENT_CONFLICT', 'The reset belongs to different saved data.');
    return receipt ? structuredClone(receipt) : null;
}

/** Startup: finish an interrupted reset. Returns the current stamp, or null for a retired account that must not be served. */
export function settleRoleplayAccountReset(base) {
    return locked(base, root => {
        const loaded = load(base);
        const current = loaded.state.pending?.kind === 'account-reset'
            ? finishAccountReset(base, root, loaded.identity, loaded.state, loaded.stateFile) : stamp(base, loaded.state);
        const retired = loaded.state.pending?.kind === 'account-reset' ? loaded.state.pending.mode !== 'reset' : loaded.state.status === 'deleted';
        if (retired) observedAccounts.delete(path.resolve(base.directories.root));
        return retired ? null : current;
    });
}

/** A retired (purged or deleted) account name gets a fresh incarnation with a new account id and data epoch. */
export function recreateRoleplayAccount(base) {
    return locked(base, root => {
        const loaded = load(base);
        if (loaded.state.status !== 'deleted' || loaded.state.pending !== null) return stamp(base, loaded.state);
        const next = { ...loaded.state, revision: loaded.state.revision + 1, accountId: crypto.randomUUID(),
            dataEpoch: loaded.state.dataEpoch + 1, status: 'ready', paths: {} };
        save(root, loaded.identity, next, loaded.stateFile);
        observedAccounts.set(path.resolve(base.directories.root), stamp(base, next));
        return stamp(base, next);
    });
}

function assertAccountIdentity(scope, state) {
    if (scope.accountId !== state.accountId || scope.dataEpoch !== state.dataEpoch) {
        throw roleplayError('ROLEPLAY_ACCOUNT_CHANGED', 'The account or its saved data was replaced. Reload before continuing.');
    }
}

export function assertRoleplayAccountCurrent(scope, state = load(scope).state) {
    assertAccountIdentity(scope, state);
    if (state.status !== 'ready') throw roleplayError('ROLEPLAY_ACCOUNT_UNAVAILABLE', 'The account has unfinished maintenance or recovery.');
    return state;
}

export function readRoleplayAccount(scope) {
    return assertRoleplayAccountCurrent(scope);
}

/** Confirm an exact uncertain publication under a fresh lock without rewriting it. */
export function reconcileRoleplayAccount(scope, expectedHash) {
    if (typeof expectedHash !== 'string' || !HASH.test(expectedHash)) throw new TypeError('An exact intended account record hash is required.');
    return locked(scope, root => {
        const loaded = load(scope);
        assertAccountIdentity(scope, loaded.state);
        if (loaded.stateFile.rawHash !== expectedHash) throw roleplayError('ROLEPLAY_PUBLICATION_DIFFERENT', 'The current protected record is not the intended publication.');
        assertSameFile(readRoleplayFile(path.join(root, 'identity.json'), 4096, { flush: true }), loaded.identityFile);
        assertSameFile(readRoleplayFile(path.join(root, 'state.json'), ROLEPLAY_STORE_MAX_BYTES, { flush: true }), loaded.stateFile);
        return loaded.state;
    });
}

/** The opaque lease permits synchronous nested storage work, not a lock bypass. */
export function withRoleplayAccountLock(scope, operation) {
    return withRoleplayAccount(scope, { accountId: scope.accountId, dataEpoch: scope.dataEpoch }, operation);
}

/** Explicit discovery uses null; mutating request handlers must supply their captured account stamp. */
function withValidatedRoleplayAccount(base, expected, operation, allowRetired, rootOwner = null) {
    if (typeof operation !== 'function' || types.isAsyncFunction(operation)) throw new TypeError('Roleplay storage operations must be synchronous.');
    if (expected !== null && (!object(expected) || !UUID.test(expected.accountId) || !integer(expected.dataEpoch) || expected.dataEpoch < 1)) {
        throw roleplayError('ROLEPLAY_ACCOUNT_CHANGED', 'A saved account identity is required. Reload before continuing.');
    }
    const run = () => {
        const loaded = load(base, expected === null);
        if (expected !== null) assertAccountIdentity(expected, loaded.state);
        const scope = stamp(base, loaded.state);
        if (!allowRetired || loaded.state.status !== 'deleted') assertRoleplayAccountCurrent(scope, loaded.state);
        const lease = Object.freeze({});
        const held = { ...loaded, scope, rootOwner, persistedRevision: loaded.state.revision,
            persistedTransferRecovery: loaded.state.transferRecovery ? structuredClone(loaded.state.transferRecovery) : null, failure: null };
        leases.set(lease, held);
        activeAccountLeases.set(path.resolve(scope.directories.root), lease);
        try {
            const result = operation(lease, { accountId: scope.accountId, dataEpoch: scope.dataEpoch });
            if (result && typeof result.then === 'function') {
                Promise.resolve(result).catch(() => {});
                throw new TypeError('Roleplay storage operations must not return promises.');
            }
            if (held.failure) throw held.failure;
            return result;
        } finally { activeAccountLeases.delete(path.resolve(scope.directories.root)); leases.delete(lease); }
    };
    if (!rootOwner) return locked(base, run);
    const root = path.dirname(path.dirname(roleplayStoreDirectory(base)));
    assertDataRootRepairOwner(rootOwner, root);
    const lockPath = getChatFileLockPath(path.join(roleplayStoreDirectory(base), 'state.json'));
    for (const filename of [lockPath, lockPath + '.owner']) {
        try { fs.lstatSync(filename); throw roleplayError('ROLEPLAY_RECOVERY_REQUIRED', 'An existing account lock needs inspection before offline repair.'); } catch (error) {
            if (error.code !== 'ENOENT') throw error;
        }
    }
    const result = run();
    assertDataRootRepairOwner(rootOwner, root);
    return result;
}

/** Explicit discovery uses null; mutating request handlers need their captured account stamp. */
export function withRoleplayAccount(base, expected, operation) {
    return withValidatedRoleplayAccount(base, expected, operation, false);
}

/** Offline repair inspection may inspect a validated retired store without reopening it. */
export function withOfflineRoleplayAccount(base, operation) {
    return withValidatedRoleplayAccount(base, null, operation, true);
}

/** Exclusive offline repair bypasses secondary account locks only with a live root-owner capability. */
export function withOwnedOfflineRoleplayAccount(rootOwner, base, operation) {
    assertDataRootRepairOwner(rootOwner, path.dirname(path.dirname(roleplayStoreDirectory(base))));
    return withValidatedRoleplayAccount(base, null, operation, true, rootOwner);
}

/** Encode a proposed next account record with the same validator and bytes as the guarded writer. */
export function encodePreparedRoleplayState(lease, state) {
    const held = roleplayLease(lease);
    if (state.accountId !== held.state.accountId || state.storageId !== held.state.storageId
        || state.owner !== held.state.owner || state.status !== held.state.status
        || state.dataEpoch !== held.state.dataEpoch + 1) throw damaged();
    return Buffer.from(JSON.stringify(encodeState(held.identity, { ...state, revision: held.persistedRevision + 1 })));
}

/** Publish only the exact staged offline repair account record under its existing account lock. */
export function publishPreparedRoleplayState(lease, bytes, oldHash, newHash, candidatePath) {
    const held = roleplayLease(lease);
    const dataRoot = path.dirname(path.dirname(held.root));
    assertDataRootRepairOwner(held.rootOwner, dataRoot);
    const expectedCandidate = path.join(dataRoot, '_neconyan-policy-repair', 'publication', path.basename(held.root) + '.json');
    if (!Buffer.isBuffer(bytes) || !HASH.test(oldHash) || !HASH.test(newHash)
        || path.resolve(candidatePath) !== expectedCandidate || held.stateFile.rawHash !== oldHash
        || crypto.createHash('sha256').update(bytes).digest('hex') !== newHash) throw damaged();
    let prepared;
    try { prepared = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { throw damaged(); }
    if (!prepared?.state || !Buffer.from(bytes).equals(encodePreparedRoleplayState(lease, prepared.state))) throw damaged();
    const destination = path.join(held.root, 'state.json');
    withRoleplayFileHandle(candidatePath, ROLEPLAY_STORE_MAX_BYTES, (candidate, readHeld) => {
        if (candidate.rawHash !== newHash || candidate.size !== bytes.length) throw damaged();
        assertSameFile(readRoleplayFile(path.join(held.root, 'identity.json'), 4096), held.identityFile);
        assertSameFile(readRoleplayFile(destination, ROLEPLAY_STORE_MAX_BYTES), held.stateFile);
        fs.renameSync(candidatePath, destination);
        fsyncDirectorySync(path.dirname(candidatePath));
        fsyncDirectorySync(path.dirname(destination));
        const written = readHeld(destination);
        if (written.rawHash !== newHash || written.size !== candidate.size || written.physical.dev !== candidate.physical.dev
            || written.physical.birthtimeNs !== candidate.physical.birthtimeNs) throw damaged();
        const reread = readRoleplayFile(destination, ROLEPLAY_STORE_MAX_BYTES);
        if (!reread || reread.rawHash !== newHash || !isDeepStrictEqual(reread.physical, written.physical)) throw damaged();
        held.stateFile = reread;
        Object.assign(held.state, prepared.state);
        held.persistedRevision = held.state.revision;
        held.persistedTransferRecovery = held.state.transferRecovery ? structuredClone(held.state.transferRecovery) : null;
        observedAccounts.set(path.resolve(held.scope.directories.root), stamp(held.scope, held.state));
    });
}

export function roleplayLease(lease) {
    const held = leases.get(lease);
    if (!held) throw new TypeError('An active Roleplay account lock is required.');
    if (held.failure) throw held.failure;
    return held;
}

/** Synchronous storage integrations keep the account-before-jobs lock order. */
export function withExistingRoleplayAccount(base, operation) {
    const active = activeAccountLeases.get(path.resolve(base.directories.root));
    if (active) {
        const { scope } = roleplayLease(active);
        if (scope.owner !== base.owner) throw roleplayError('ROLEPLAY_ACCOUNT_CHANGED', 'The signed-in account changed.');
        return operation(active, { accountId: scope.accountId, dataEpoch: scope.dataEpoch });
    }
    return withRoleplayAccount(base, null, operation);
}

/** Keep the account lock through a legacy recovery or migration publication. */
export function withUntrackedRoleplayFiles(base, filenames, operation) {
    return withRoleplayAccount(base, null, lease => {
        assertUntrackedRoleplayFiles(lease, filenames);
        return operation();
    });
}

/** Returns the account scope when its protected store was bootstrapped, or null for ordinary storage that cannot hold tracked files. */
export function roleplayAccountBase(directories) {
    try {
        const base = { owner: path.basename(directories.root), directories };
        return fs.existsSync(path.join(roleplayStoreDirectory(base), 'identity.json')) ? base : null;
    } catch {
        return null;
    }
}

/**
 * The current account stamp, captured when long-running or deferred work starts so its later writes
 * are refused if the account is reset or re-created in between.
 */
export function roleplayAccountStamp(base) {
    return withRoleplayAccount(base, null, (_lease, current) => ({ accountId: current.accountId, dataEpoch: current.dataEpoch }));
}

/** Classifies an account file as a protected Roleplay path, or null when it is ordinary storage. */
export function roleplayFileLocator(scope, filename) {
    const child = key => {
        const value = path.relative(scope.directories[key], filename);
        return value && value !== '..' && !value.startsWith('..' + path.sep) && !path.isAbsolute(value) ? value : null;
    };
    const character = child('characters');
    const group = child('groups');
    const groupChat = child('groupChats');
    const soloChat = child('chats');
    // Names the store could never track (for example ':' or '?') are ordinary files, never protected ones.
    if (character && !character.includes(path.sep) && character.toLowerCase().endsWith('.png')) {
        return safeIdentifier(roleplayAvatarOwner(character)) ? { kind: 'character', locator: { avatar: character } } : null;
    }
    if (group && !group.includes(path.sep) && group.endsWith('.json')) {
        return safeIdentifier(group.slice(0, -5)) ? { kind: 'group', locator: { groupId: group.slice(0, -5) } } : null;
    }
    if (groupChat && !groupChat.includes(path.sep) && groupChat.endsWith('.jsonl')) {
        return safeIdentifier(groupChat.slice(0, -6)) ? { kind: 'chat', locator: { group: true, chat: groupChat.slice(0, -6) } } : null;
    }
    if (soloChat && soloChat.endsWith('.jsonl') && soloChat.split(path.sep).length === 2) {
        const [avatar, chatFile] = soloChat.split(path.sep);
        return safeIdentifier(avatar) && safeIdentifier(chatFile.slice(0, -6))
            ? { kind: 'chat', locator: { group: false, avatar: avatar + '.png', chat: chatFile.slice(0, -6) } } : null;
    }
    return null;
}

export function assertUntrackedRoleplayFiles(lease, filenames) {
    const { state, scope } = roleplayLease(lease);
    if (state.pending) throw roleplayError('ROLEPLAY_RECOVERY_REQUIRED', 'Pending protected Roleplay work must finish first.');
    for (const filename of filenames) {
        const found = roleplayFileLocator(scope, filename);
        const relative = path.relative(scope.directories.root, filename);
        if (!found && (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative))) {
            throw roleplayError('ROLEPLAY_INVALID', 'Legacy target is outside recognised account data.', 400);
        }
        const sameProtectedPath = value => {
            const saved = value.locator;
            const expected = value.kind === 'character' ? path.join(scope.directories.characters, saved.avatar)
                : value.kind === 'group' ? path.join(scope.directories.groups, saved.groupId + '.json')
                    : saved.group ? path.join(scope.directories.groupChats, saved.chat + '.jsonl')
                        : path.join(scope.directories.chats, roleplayAvatarOwner(saved.avatar), saved.chat + '.jsonl');
            return path.resolve(filename) === path.resolve(expected);
        };
        // Resources from an earlier account id or data epoch were retired by a reset; they no longer own any path.
        const current = Object.values(state.resources).filter(value => value.accountId === state.accountId && value.dataEpoch === state.dataEpoch);
        if (found && (current.some(value => sameProtectedPath(value) || (value.kind === found.kind && isDeepStrictEqual(value.locator, found.locator)))
                || state.paths[roleplayPathKey(state, found.kind, found.locator)]
                || (state.pending?.kind === 'chat-write' && found.kind === 'chat' && isDeepStrictEqual(state.pending.locator, found.locator)))) {
            throw roleplayError('ROLEPLAY_SOURCE_CHANGED', 'Legacy work cannot change an observed Roleplay file.');
        }
        const journal = readRoleplayWriteJournal(filename, { allowMissingParent: true });
        const journalTarget = journal && decodeFileWriteRecovery(journal.bytes, 64 * 1024 * 1024);
        if (journal && !journalTarget) throw roleplayError('ROLEPLAY_RECOVERY_REQUIRED', 'Legacy recovery evidence could not be proved untracked.');
        // Ordinary names can still alias a protected inode. Never pass a symlink to a legacy writer:
        // a dangling link could create a protected target without having a physical identity yet.
        const alias = fs.lstatSync(filename, { bigint: true, throwIfNoEntry: false });
        if (alias?.isSymbolicLink()) throw roleplayError('ROLEPLAY_SOURCE_CHANGED', 'Legacy work cannot follow a symbolic link in account data.');
        const physicals = [alias].filter(Boolean).map(stats => ({ dev: String(stats.dev), ino: String(stats.ino), birthtimeNs: String(stats.birthtimeNs) }));
        if (journal) physicals.push(journal.physical);
        const protectedPhysicals = current.map(value => value.head.physical);
        if (state.pending) protectedPhysicals.push(state.pending.before?.physical, state.pending.appliedPhysical, state.pending.journal?.physical);
        if (physicals.some(physical => protectedPhysicals.some(saved => saved && isDeepStrictEqual(physical, saved)))
            || (journalTarget && protectedPhysicals.some(saved => saved && saved.dev === journalTarget.dev && saved.ino === journalTarget.ino
                && (!journalTarget.birthtime || saved.birthtimeNs === journalTarget.birthtime)))) {
            throw roleplayError('ROLEPLAY_SOURCE_CHANGED', 'Legacy work cannot change an observed Roleplay file.');
        }
    }
}

setFileWriteRecoveryGuard((filename, recover) => {
    const target = path.resolve(filename);
    const base = [...observedAccounts.values()].find(({ directories }) =>
        ['characters', 'groups', 'groupChats', 'chats'].some(key => {
            const relative = path.relative(directories[key], target);
            return relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
        }));
    if (!base) return recover();
    try {
        const active = activeAccountLeases.get(path.resolve(base.directories.root));
        if (active) {
            assertUntrackedRoleplayFiles(active, [target]);
            return recover();
        }
        return withUntrackedRoleplayFiles(base, [target], recover);
    } catch (error) {
        if (error?.code?.startsWith('ROLEPLAY_')) return false;
        throw error;
    }
});

/** Confirm loaded write-ahead evidence before publishing content or acknowledging a saved receipt. */
export function confirmRoleplayAccount(lease) {
    const held = roleplayLease(lease);
    try {
        assertSameFile(readRoleplayFile(path.join(held.root, 'identity.json'), 4096, { flush: true }), held.identityFile);
        assertSameFile(readRoleplayFile(path.join(held.root, 'state.json'), ROLEPLAY_STORE_MAX_BYTES, { flush: true }), held.stateFile);
        // An explicit transfer repair archived these exact journals before adopting
        // current bytes. Finish their retirement after a crash, never replay them.
        const recovery = held.persistedTransferRecovery;
        if (recovery?.dataEpoch === held.state.dataEpoch) for (const journal of recovery.journals) {
            const filename = path.join(held.scope.directories[journal.library], ...journal.relative.split('/').slice(1));
            const current = readRoleplayFile(filename, FILE_WRITE_RECOVERY_MAX_BYTES, { allowMissingParent: true });
            if (!current || current.rawHash !== journal.rawHash || !isDeepStrictEqual(current.physical, journal.physical)) continue;
            fs.unlinkSync(filename);
            fsyncDirectorySync(path.dirname(filename));
        }
    } catch (failure) {
        held.failure = failure;
        throw failure;
    }
}

export function saveRoleplayAccount(lease) {
    const held = roleplayLease(lease);
    try {
        assertSameFile(readRoleplayFile(path.join(held.root, 'identity.json'), 4096), held.identityFile);
        const candidate = { ...held.state, revision: held.persistedRevision + 1 };
        held.stateFile = save(held.root, held.identity, candidate, held.stateFile);
        held.persistedRevision = candidate.revision;
        held.state.revision = candidate.revision;
        held.persistedTransferRecovery = candidate.transferRecovery ? structuredClone(candidate.transferRecovery) : null;
        observedAccounts.set(path.resolve(held.scope.directories.root), stamp(held.scope, held.state));
        return candidate.revision;
    } catch (failure) {
        held.failure = failure;
        throw failure;
    }
}
