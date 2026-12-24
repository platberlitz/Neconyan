import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRoleplayDirectory, roleplayError, roleplayLease } from '../roleplay-store.js';
import { fsyncDirectorySync, getConfigValue, tryWriteFileSync } from '../util.js';
import { formatLocaleSlots } from '../../public/scripts/localization-format.js';
import { uiText } from '../../public/scripts/ui-text.js';

export const LITTERBOX_SCHEMA = 1;
export const LITTERBOX_PAGE_SIZE = 50;
export const LITTERBOX_DEFAULT_RETENTION_DAYS = 30;
export const LITTERBOX_MAX_RETENTION_DAYS = 365;
export const LITTERBOX_KINDS = Object.freeze(['character', 'chat', 'group-chat', 'group', 'lorebook', 'preset', 'persona', 'background',
    'conversation-dm', 'conversation-group', 'agent', 'agent-group', 'story']);
const KINDS = new Set(LITTERBOX_KINDS);
const MAIN_ROLES = Object.freeze({ character: 'card', chat: 'chat', 'group-chat': 'chat' });
/** The role of the one file that decides whether an item's original is still there. */
export const mainRoleOf = kind => MAIN_ROLES[kind] ?? 'record';
const ROLES = new Set(['card', 'chat', 'memory-archive', 'memory-guard', 'story-sidecar', 'scratchpad-sessions', 'scratchpad-selection', 'history', 'record', 'leftover']);
const STATES = new Set(['staging', 'staged', 'committed', 'restoring', 'purging']);
const MOVES = Object.freeze({
    staging: ['staged'],
    staged: ['committed'],
    committed: ['restoring', 'purging'],
    restoring: ['committed'],
    purging: [],
});
const ITEM_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const HASH = /^[a-f0-9]{64}$/;
const CHUNK = 1024 * 1024;
const FREE_SPACE_MARGIN = 32 * 1024 * 1024;
const PURGING_PREFIX = '.purging-';
const DAMAGED_MANIFEST = 'manifest.damaged';

/** Copies being made by this process. Recovery must not mistake one for the remains of a crash. */
const working = new Set();

export const litterboxEnabled = () => getConfigValue('litterbox.enabled', true, 'boolean') === true;
export const isLitterboxId = value => typeof value === 'string' && ITEM_ID.test(value);
export const newLitterboxId = () => crypto.randomUUID();

function gone() {
    return roleplayError('LITTERBOX_ITEM_GONE', 'That item is no longer in the Litterbox.', 404);
}

function invalid(message = 'The Litterbox item is invalid.') {
    return roleplayError('LITTERBOX_INVALID', message, 409);
}

export function sourceChanged() {
    return roleplayError('LITTERBOX_SOURCE_CHANGED', uiText('This changed while it was being moved. Nothing was deleted. Try again.'), 409);
}

const exists = filename => {
    try { return fs.lstatSync(filename); } catch (error) {
        if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null;
        throw error;
    }
};

export const litterboxRoot = directories => path.join(path.resolve(directories.root), 'litterbox');
const itemsRoot = directories => path.join(litterboxRoot(directories), 'items');

function itemDirectory(directories, id) {
    if (!isLitterboxId(id)) throw gone();
    return path.join(itemsRoot(directories), id);
}

/** Payload paths are kept with forward slashes, so an item made on one system can be restored on another. */
export function assertItemPath(relative) {
    const segments = typeof relative === 'string' ? relative.split('/') : [];
    if (!segments.length || relative.length > 4096 || relative.includes('\0') || segments[0] === 'litterbox'
        || segments.some(segment => !segment || segment === '.' || segment === '..')
        || (process.platform === 'win32' && /[\\:]/.test(relative))) throw invalid('The Litterbox path is invalid.');
    return relative;
}

export function itemPathOf(directories, filename) {
    return assertItemPath(path.relative(path.resolve(directories.root), path.resolve(filename)).split(path.sep).join('/'));
}

export const originalPath = (item, relative) => path.join(path.resolve(item.directories.root), ...assertItemPath(relative).split('/'));
export const payloadPath = (item, relative) => path.join(item.directory, 'payload', ...assertItemPath(relative).split('/'));

/** Every folder on the way must be a real folder, so a link cannot lead a copy out of the account. */
function assertPlainParents(root, filename) {
    let current = path.dirname(filename);
    while (current !== root) {
        if (!current.startsWith(root + path.sep)) throw invalid('The Litterbox path is invalid.');
        const stat = exists(current);
        if (stat && !stat.isDirectory()) throw invalid('The Litterbox path is invalid.');
        current = path.dirname(current);
    }
}

function assertPlainFile(filename) {
    const stat = exists(filename);
    if (!stat) throw sourceChanged();
    if (!stat.isFile()) throw invalid('Only ordinary files can be moved to the Litterbox.');
    return stat;
}

function digestSync(filename) {
    const hash = crypto.createHash('sha256');
    const handle = fs.openSync(filename, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
        if (!fs.fstatSync(handle).isFile()) throw invalid();
        const buffer = Buffer.allocUnsafe(CHUNK);
        let size = 0;
        for (let read = fs.readSync(handle, buffer, 0, CHUNK, null); read; read = fs.readSync(handle, buffer, 0, CHUNK, null)) {
            hash.update(buffer.subarray(0, read));
            size += read;
        }
        return { size, sha256: hash.digest('hex') };
    } finally {
        fs.closeSync(handle);
    }
}

function flushFileSync(filename) {
    const handle = fs.openSync(filename, 'r+');
    try { fs.fsyncSync(handle); } finally { fs.closeSync(handle); }
}

/** Temporary file, flush, rename: a record is always whole. An unreadable one would stop the Clean-Up scan. */
function writeRecordSync(filename, value) {
    const temporary = path.join(path.dirname(filename), `.litterbox-${crypto.randomUUID()}.tmp`);
    try {
        tryWriteFileSync(temporary, JSON.stringify(value, null, 2), 'utf8', { expectedFileAbsent: true, durable: true });
        fs.renameSync(temporary, filename);
    } catch (error) {
        fs.rmSync(temporary, { force: true });
        throw error;
    }
    fsyncDirectorySync(path.dirname(filename));
}

const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function manifestProblem(value, id) {
    if (!plain(value) || value.id !== id || !KINDS.has(value.kind) || !STATES.has(value.state)) return true;
    if (typeof value.label !== 'string' || !plain(value.origin) || !isLitterboxId(value.batch) || !Array.isArray(value.files)) return true;
    if (value.deletedAt !== null && !Number.isSafeInteger(value.deletedAt)) return true;
    const seen = new Set();
    for (const file of value.files) {
        if (!plain(file) || !ROLES.has(file.role) || !HASH.test(file.sha256) || !Number.isSafeInteger(file.size) || file.size < 0 || seen.has(file.path)) return true;
        try { assertItemPath(file.path); } catch { return true; }
        seen.add(file.path);
    }
    return value.restore !== null && (!plain(value.restore) || !Array.isArray(value.restore.steps));
}

/**
 * @returns {{manifest: any} | {unreadable: true} | null} null when the folder holds no record at all
 */
function readManifest(directory, id) {
    const filename = path.join(directory, 'manifest.json');
    let text;
    try { text = fs.readFileSync(filename, 'utf8'); } catch (error) {
        // Only content that was really read may be judged damaged: a passing disk error must not retire an item.
        if (error?.code !== 'ENOENT') throw error;
        return exists(path.join(directory, DAMAGED_MANIFEST)) ? { unreadable: true } : null;
    }
    let value;
    try { value = JSON.parse(text); } catch { value = undefined; }
    // Written by a later version: leave it alone for that version to read.
    if (Number.isSafeInteger(value?.schema) && value.schema > LITTERBOX_SCHEMA) return { unreadable: true };
    if (value?.schema === LITTERBOX_SCHEMA && !manifestProblem(value, id)) return { manifest: value };
    fs.renameSync(filename, path.join(directory, DAMAGED_MANIFEST));
    fsyncDirectorySync(directory);
    return { unreadable: true };
}

function folderFiles(directory) {
    const files = [];
    const visit = current => {
        for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
            const filename = path.join(current, entry.name);
            if (entry.isDirectory()) visit(filename);
            else files.push(filename);
        }
    };
    if (exists(directory)?.isDirectory()) visit(directory);
    return files;
}

/** The kept files of an item, for a download. Works without a readable record, so a damaged item can still be saved. */
export function keptFiles(directories, id) {
    const directory = itemDirectory(directories, id);
    if (!exists(directory)?.isDirectory()) throw gone();
    const payload = path.join(directory, 'payload');
    const files = folderFiles(payload).filter(filename => fs.lstatSync(filename).isFile());
    if (!files.length) throw gone();
    return { label: readManifest(directory, id)?.manifest?.label ?? '', files: files.map(filename => ({ filename, name: path.relative(payload, filename).split(path.sep).join('/') })) };
}

function saveManifest(item) {
    writeRecordSync(path.join(item.directory, 'manifest.json'), item.manifest);
    return item;
}

function moveState(item, state) {
    if (!MOVES[item.manifest.state]?.includes(state)) throw invalid(`A Litterbox item cannot go from ${item.manifest.state} to ${state}.`);
    item.manifest.state = state;
}

/** Renamed first, so a removal cut short can never be mistaken for an item that still holds its files. */
function removeItemFolder(directory) {
    const parent = path.dirname(directory);
    const name = path.basename(directory);
    const leaving = name.startsWith(PURGING_PREFIX) ? directory : path.join(parent, PURGING_PREFIX + name);
    if (leaving !== directory) {
        fs.renameSync(directory, leaving);
        fsyncDirectorySync(parent);
    }
    fs.rmSync(leaving, { recursive: true, force: true });
    if (exists(parent)) fsyncDirectorySync(parent);
}

const leaseDirectories = lease => roleplayLease(lease).scope.directories;

function assertLeaseItem(lease, item) {
    if (path.resolve(leaseDirectories(lease).root) !== path.resolve(item.directories.root)) throw invalid();
}

export function createItem(directories, { kind, label, origin = {}, batch } = {}) {
    if (!KINDS.has(kind) || !plain(origin)) throw invalid();
    const id = crypto.randomUUID();
    const directory = itemDirectory(directories, id);
    createRoleplayDirectory(path.join(directory, 'payload'), path.resolve(directories.root));
    working.add(id);
    const item = {
        directories, directory, id,
        manifest: {
            schema: LITTERBOX_SCHEMA, id, batch: isLitterboxId(batch) ? batch : id, kind, label: String(label ?? ''), origin, deletedAt: null, state: 'staging',
            files: [], bytes: 0, counts: {}, linked: {}, mewmory: { stories: [] }, timeMachine: null, restore: null,
        },
    };
    try { return saveManifest(item); } catch (error) {
        working.delete(id);
        removeItemFolder(directory);
        throw error;
    }
}

function prepareCopy(item, relative, role) {
    if (item.manifest.state !== 'staging' || !ROLES.has(role)) throw invalid();
    if (item.manifest.files.some(file => file.path === relative)) throw invalid('The Litterbox path is already in use.');
    const root = path.resolve(item.directories.root);
    const source = originalPath(item, relative);
    const target = payloadPath(item, relative);
    assertPlainParents(root, source);
    assertPlainFile(source);
    createRoleplayDirectory(path.dirname(target), root);
    return { source, target };
}

function recordCopy(item, relative, role, { size, sha256 }, extra) {
    const file = { ...extra, path: relative, size, sha256, role };
    item.manifest.files.push(file);
    item.manifest.bytes += size;
    return file;
}

const COPY_FLAGS = fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE;

/** `extra` is kept on the file's record, such as the chat a file belongs to. */
export async function copyIntoItem(item, relative, role, extra) {
    const { source, target } = prepareCopy(item, relative, role);
    await fs.promises.copyFile(source, target, COPY_FLAGS);
    await fs.promises.chmod(target, 0o600);
    const hash = crypto.createHash('sha256');
    let size = 0;
    const handle = await fs.promises.open(target, 'r+');
    try {
        const buffer = Buffer.allocUnsafe(CHUNK);
        for (let { bytesRead } = await handle.read(buffer, 0, CHUNK, null); bytesRead; { bytesRead } = await handle.read(buffer, 0, CHUNK, null)) {
            hash.update(buffer.subarray(0, bytesRead));
            size += bytesRead;
        }
        await handle.sync();
    } finally {
        await handle.close();
    }
    fsyncDirectorySync(path.dirname(target));
    return recordCopy(item, relative, role, { size, sha256: hash.digest('hex') }, extra);
}

export function copyIntoItemSync(item, relative, role) {
    const { source, target } = prepareCopy(item, relative, role);
    fs.copyFileSync(source, target, COPY_FLAGS);
    fs.chmodSync(target, 0o600);
    flushFileSync(target);
    fsyncDirectorySync(path.dirname(target));
    return recordCopy(item, relative, role, digestSync(target));
}

/** A payload file that never existed in the library under that name, such as the records of a Conversation thread. */
export function writeIntoItemSync(item, relative, role, data) {
    if (item.manifest.state !== 'staging' || !ROLES.has(role) || item.manifest.files.some(file => file.path === relative)) throw invalid();
    const target = payloadPath(item, relative);
    createRoleplayDirectory(path.dirname(target), path.resolve(item.directories.root));
    tryWriteFileSync(target, data, { mode: 0o600 }, { expectedFileAbsent: true, durable: true });
    fsyncDirectorySync(path.dirname(target));
    return Object.assign(recordCopy(item, relative, role, digestSync(target)), { derived: true });
}

export function markStaged(item, { linked, mewmory, counts, timeMachine } = {}) {
    if (!item.manifest.files.length) throw invalid();
    moveState(item, 'staged');
    if (linked) Object.assign(item.manifest.linked, linked);
    if (mewmory) item.manifest.mewmory = mewmory;
    if (counts) item.manifest.counts = counts;
    if (timeMachine) item.manifest.timeMachine = timeMachine;
    return saveManifest(item);
}

export function fileMatches(filename, file) {
    const stat = exists(filename);
    if (!stat?.isFile() || stat.size !== file.size) return false;
    return digestSync(filename).sha256 === file.sha256;
}

export const payloadIntact = (item, file) => fileMatches(payloadPath(item, file.path), file);

export function assertOriginalsUnchangedLocked(lease, item) {
    assertLeaseItem(lease, item);
    const root = path.resolve(item.directories.root);
    for (const file of item.manifest.files) {
        if (file.derived) continue;
        const source = originalPath(item, file.path);
        assertPlainParents(root, source);
        if (!fileMatches(source, file)) throw sourceChanged();
    }
}

export function commitItemLocked(lease, item, now = Date.now()) {
    assertLeaseItem(lease, item);
    moveState(item, 'committed');
    item.manifest.deletedAt = now;
    saveManifest(item);
    working.delete(item.id);
    return itemReceipt(item);
}

/** What a delete answers with. The Undo message needs nothing more. */
/** Every chat is a store transaction of about 0.1 s. More than this many run as a saved job, with other requests in between. */
export const LARGE_RESTORE_CHATS = 10;
const largeRestore = manifest => (manifest.counts.chats ?? 0) > LARGE_RESTORE_CHATS;
export const itemReceipt = ({ manifest }) => ({ id: manifest.id, batch: manifest.batch, kind: manifest.kind, label: manifest.label, ...(largeRestore(manifest) ? { large: true } : {}) });

/** Merges data that only the browser holds, sent after the delete answered. */
export function annotateItemLocked(lease, id, linked) {
    const item = readItem(leaseDirectories(lease), id);
    if (item.manifest.state !== 'committed' || !plain(linked)) throw gone();
    Object.assign(item.manifest.linked, linked);
    return saveManifest(item);
}

/** Only for an item whose delete did not happen. Committed items leave through a restore or a purge. */
export function discardItem(directories, id) {
    const directory = itemDirectory(directories, id);
    try {
        const saved = exists(directory) && readManifest(directory, id);
        if (saved?.manifest && !['staging', 'staged'].includes(saved.manifest.state)) throw invalid('This item is already in the Litterbox.');
        if (exists(directory)) removeItemFolder(directory);
    } finally {
        working.delete(id);
    }
}

export const releaseItem = item => { if (item) working.delete(item.id); };
export const itemInProgress = id => working.has(id);

export function readItem(directories, id) {
    const directory = itemDirectory(directories, id);
    if (!exists(directory)?.isDirectory()) throw gone();
    const saved = readManifest(directory, id);
    if (!saved) throw gone();
    if (saved.unreadable) throw roleplayError('LITTERBOX_ITEM_UNREADABLE', uiText('This item is damaged and cannot be read.'), 409);
    return { directories, directory, id, manifest: saved.manifest };
}

/** Folder names under items/, including purges that were cut short. */
export function itemFolders(directories) {
    let entries;
    try { entries = fs.readdirSync(itemsRoot(directories), { withFileTypes: true }); } catch (error) {
        if (error?.code === 'ENOENT') return [];
        throw error;
    }
    return entries.filter(entry => entry.isDirectory()).map(entry => {
        const purging = entry.name.startsWith(PURGING_PREFIX);
        return { id: purging ? entry.name.slice(PURGING_PREFIX.length) : entry.name, purging };
    }).filter(entry => isLitterboxId(entry.id));
}

/** Every readable item, plus the size and date of the unreadable ones. */
export function readAllItems(directories) {
    const items = [];
    const unreadable = [];
    for (const { id, purging } of itemFolders(directories)) {
        if (purging) continue;
        const directory = itemDirectory(directories, id);
        let saved;
        try { saved = readManifest(directory, id); } catch (error) {
            if (error?.code === 'ENOENT') continue;
            throw error;
        }
        if (saved?.manifest) items.push({ directories, directory, id, manifest: saved.manifest });
        else if (saved?.unreadable || (!working.has(id) && folderFiles(path.join(directory, 'payload')).length)) unreadable.push({ id, directory });
    }
    return { items, unreadable };
}

function unreadableRow({ id, directory }) {
    let bytes = 0;
    let deletedAt = null;
    try {
        deletedAt = Math.trunc(fs.statSync(directory).mtimeMs);
        bytes = folderFiles(path.join(directory, 'payload')).reduce((total, filename) => total + fs.lstatSync(filename).size, 0);
    } catch { /* The row is still worth showing without its size. */ }
    return { id, batch: id, kind: 'unreadable', label: '', deletedAt, bytes, counts: {}, origin: {}, state: 'unreadable' };
}

const listed = new Set(['committed', 'restoring']);

export function listItems(directories, { offset = 0, limit = LITTERBOX_PAGE_SIZE, kind } = {}) {
    const { items, unreadable } = readAllItems(directories);
    const rows = [
        ...items.filter(item => listed.has(item.manifest.state) && !restoreDone(item)).map(({ manifest }) => ({
            id: manifest.id, batch: manifest.batch, kind: manifest.kind, label: manifest.label, origin: manifest.origin, deletedAt: manifest.deletedAt,
            bytes: manifest.bytes, counts: manifest.counts, state: manifest.state, large: largeRestore(manifest),
        })),
        ...unreadable.map(unreadableRow),
    ].sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0) || (a.id < b.id ? -1 : 1));
    const wanted = Array.isArray(kind) ? new Set(kind) : kind ? new Set([kind]) : null;
    const matching = wanted ? rows.filter(row => wanted.has(row.kind)) : rows;
    const kinds = {};
    for (const row of rows) kinds[row.kind] = (kinds[row.kind] ?? 0) + 1;
    const start = Number.isSafeInteger(offset) && offset > 0 ? offset : 0;
    const size = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, LITTERBOX_PAGE_SIZE) : LITTERBOX_PAGE_SIZE;
    return {
        items: matching.slice(start, start + size), offset: start, total: matching.length, ids: matching.map(row => row.id), kinds,
        bytes: rows.reduce((total, row) => total + row.bytes, 0), count: rows.length,
    };
}

export const restoreStepKey = (id, n) => `litterbox:${id}:restore:${n}`;

/** Linked data the server puts back or reports by itself. Anything else is written by the page. */
const SERVER_LINKS = new Set(['notebooks', 'defaultMarker', 'conversationLinks', 'storyLorebook']);

/** A restore of only some of the files carries no links: they stay with the rest of the item. */
export const pageMustConfirm = item => !item.manifest.restore?.partial && Object.keys(item.manifest.linked).some(name => !SERVER_LINKS.has(name));
/** Every file is back. Such an item only waits for the page to confirm the links it writes. */
export const restoreDone = item => item.manifest.state === 'restoring' && item.manifest.restore.steps.every(step => step.done);

/** A restore that was cut short keeps its first list of steps, so a finished step is never planned again. */
export function beginRestoreLocked(lease, id, steps, plan = {}) {
    const item = readItem(leaseDirectories(lease), id);
    if (item.manifest.state === 'restoring') return item;
    if (item.manifest.state !== 'committed') throw gone();
    if (!Array.isArray(steps) || !steps.length) throw invalid();
    moveState(item, 'restoring');
    item.manifest.restore = { ...plan, steps: steps.map((step, index) => ({ ...step, n: index + 1, operationKey: restoreStepKey(id, index + 1), done: false })) };
    return saveManifest(item);
}

export function markRestoreStepLocked(lease, item, n, result) {
    assertLeaseItem(lease, item);
    const step = item.manifest.restore?.steps.find(entry => entry.n === n);
    if (item.manifest.state !== 'restoring' || !step) throw invalid();
    step.done = true;
    if (result !== undefined) step.result = result;
    return saveManifest(item);
}

/** Keeps a change to the plan, such as a new name, before anything is written under it. */
export function saveRestorePlanLocked(lease, item) {
    assertLeaseItem(lease, item);
    if (item.manifest.state !== 'restoring') throw invalid();
    return saveManifest(item);
}

/** After a restore of only some of the files, the rest stays in the Litterbox as the same item. */
function keepRestOfItem(item) {
    const { manifest } = item;
    const restored = new Set(manifest.restore.steps.filter(step => !step.result?.kept).flatMap(step => step.files ?? []));
    const removed = manifest.files.filter(file => restored.has(file.path));
    moveState(item, 'committed');
    manifest.files = manifest.files.filter(file => !restored.has(file.path));
    manifest.bytes = manifest.files.reduce((total, file) => total + file.size, 0);
    if (manifest.counts.chats !== undefined) manifest.counts.chats = manifest.files.filter(file => file.role === 'chat').length;
    manifest.restore = null;
    saveManifest(item);
    for (const file of removed) fs.rmSync(payloadPath(item, file.path), { force: true });
}

export function finishRestoreLocked(lease, item) {
    assertLeaseItem(lease, item);
    if (item.manifest.state !== 'restoring' || item.manifest.restore.steps.some(step => !step.done)) throw invalid();
    if (item.manifest.restore.partial) keepRestOfItem(item);
    else removeItemFolder(item.directory);
}

/** Only while nothing has been put back yet. */
export function refuseRestoreLocked(lease, item) {
    assertLeaseItem(lease, item);
    if (item.manifest.restore?.steps.some(step => step.done)) throw invalid();
    moveState(item, 'committed');
    item.manifest.restore = null;
    return saveManifest(item);
}

const purgingDirectory = (directories, id) => path.join(itemsRoot(directories), PURGING_PREFIX + id);

/** After this the item is out of every list, whatever happens to the rest of the removal. */
export function beginPurgeLocked(lease, id) {
    const item = readItem(leaseDirectories(lease), id);
    if (item.manifest.state !== 'purging') {
        if (item.manifest.state === 'restoring') throw roleplayError('LITTERBOX_RESTORING', formatLocaleSlots(uiText('${0} is being restored, so it cannot be deleted.'), item.manifest.label), 409);
        if (item.manifest.state !== 'committed') throw gone();
        moveState(item, 'purging');
        saveManifest(item);
    }
    const directory = purgingDirectory(item.directories, id);
    fs.renameSync(item.directory, directory);
    fsyncDirectorySync(path.dirname(directory));
    return { ...item, directory };
}

/** An item on its way out, or null when its record is already gone or cannot be read. */
export function readPurging(directories, id) {
    if (!isLitterboxId(id)) throw gone();
    const directory = purgingDirectory(directories, id);
    const saved = exists(directory) ? readManifest(directory, id) : null;
    return saved?.manifest ? { directories, directory, id, manifest: saved.manifest } : null;
}

export function finishPurge(directories, id) {
    if (!isLitterboxId(id)) throw gone();
    removeItemFolder(purgingDirectory(directories, id));
}

/** Deleting a damaged item is only ever the person's own choice, never the timer's. */
export function removeUnreadableLocked(lease, id) {
    const directories = leaseDirectories(lease);
    if (!readAllItems(directories).unreadable.some(item => item.id === id)) throw gone();
    fs.renameSync(itemDirectory(directories, id), purgingDirectory(directories, id));
    fsyncDirectorySync(itemsRoot(directories));
}

/** A folder left by a crash before its first record was written. It never held a copy. */
export function removeEmptyFolderLocked(lease, id) {
    const directory = itemDirectory(leaseDirectories(lease), id);
    if (exists(path.join(directory, 'manifest.json')) || exists(path.join(directory, DAMAGED_MANIFEST)) || folderFiles(path.join(directory, 'payload')).length) return false;
    removeItemFolder(directory);
    return true;
}

export const validRetentionDays = value => value === null || (Number.isSafeInteger(value) && value >= 1 && value <= LITTERBOX_MAX_RETENTION_DAYS);

function readRecord(filename) {
    try { return JSON.parse(fs.readFileSync(filename, 'utf8')); } catch (error) {
        if (error?.code === 'ENOENT') return undefined;
        if (error instanceof SyntaxError) return null;
        throw error;
    }
}

export function readLitterboxSettings(directories) {
    const saved = readRecord(path.join(litterboxRoot(directories), 'settings.json'));
    // A timer choice that cannot be read must not delete anything, so it counts as Never until it is set again.
    if (saved !== undefined && !(plain(saved) && validRetentionDays(saved.retentionDays))) return { schema: LITTERBOX_SCHEMA, retentionDays: null, unreadable: true };
    return { schema: LITTERBOX_SCHEMA, retentionDays: saved ? saved.retentionDays : LITTERBOX_DEFAULT_RETENTION_DAYS };
}

export function writeLitterboxSettingsLocked(lease, { retentionDays }) {
    if (!validRetentionDays(retentionDays)) throw roleplayError('LITTERBOX_SETTINGS_INVALID', 'Choose between 1 and 365 days, or Never.', 400);
    const directories = leaseDirectories(lease);
    const value = { schema: LITTERBOX_SCHEMA, retentionDays };
    createRoleplayDirectory(litterboxRoot(directories), path.resolve(directories.root));
    writeRecordSync(path.join(litterboxRoot(directories), 'settings.json'), value);
    return value;
}

export function readLitterboxState(directories) {
    const saved = readRecord(path.join(litterboxRoot(directories), 'state.json'));
    return {
        schema: LITTERBOX_SCHEMA,
        lastPassAt: Number.isSafeInteger(saved?.lastPassAt) ? saved.lastPassAt : null,
        items: plain(saved?.items) ? saved.items : {},
        purgedTargets: Array.isArray(saved?.purgedTargets) ? saved.purgedTargets : [],
    };
}

export function writeLitterboxStateLocked(lease, state) {
    const directories = leaseDirectories(lease);
    createRoleplayDirectory(litterboxRoot(directories), path.resolve(directories.root));
    writeRecordSync(path.join(litterboxRoot(directories), 'state.json'), { ...state, schema: LITTERBOX_SCHEMA });
}

/** True when the size of the disk cannot be read: the copy itself then finds out. */
export function freeSpaceFor(directories, bytes) {
    try {
        const { bavail, bsize } = fs.statfsSync(directories.root);
        return bavail * bsize >= bytes + FREE_SPACE_MARGIN;
    } catch {
        return true;
    }
}

export function noRoom(label) {
    return roleplayError('LITTERBOX_NO_ROOM', formatLocaleSlots(uiText('There is no room to keep a copy of ${0}. Nothing was deleted.'), label), 507);
}
