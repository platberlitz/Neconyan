import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual, TextDecoder } from 'node:util';
import { parseChatJsonl } from './chat-recovery.js';
import { uiText } from '../public/scripts/ui-text.js';
import { FILE_WRITE_RECOVERY_MAX_BYTES, fsyncDirectorySync } from './util.js';
import { normaliseRoleplayLocator, normaliseRoleplayGroupId, roleplayChatPath, roleplayEntityContent,
    roleplayParsedContentHash } from './generation/roleplay-source.js';
import { confirmRoleplayAccount, createRoleplayDirectory, inspectRoleplayFileStat, readRoleplayFile, readRoleplayWriteJournal,
    ROLEPLAY_RECOVERY_RESERVE_BYTES, roleplayAvatarOwner, roleplayError, roleplayFileLocator, roleplayFilePhysical, roleplayLease,
    roleplayPathKey, sameRoleplayFile, sameRoleplayFileStat, saveRoleplayAccount, validRoleplayAvatar, withRoleplayAccount } from './roleplay-store.js';
import { formatLocaleSlots } from '../public/scripts/localization-format.js';

/*
 * Selective repair for tracked Roleplay files that were edited or replaced outside Neconyan.
 *
 * A review hashes tracked files without holding the account lock, so chats keep working while a large library is
 * checked. It only reports: nothing is written. Accepting a selection takes the account lock, proves each chosen file
 * still holds exactly the bytes and identity the review saw, backs up just those files and their previous tracking
 * records, and only then adopts their current contents. Every other record, including unselected changes, is left as
 * it was, so those files stay protected and keep failing until they are accepted or restored.
 */

const FILE_LIMIT = Math.max(64 * 1024 * 1024, FILE_WRITE_RECOVERY_MAX_BYTES);
const READ_CHUNK = 1024 * 1024;
const REVIEW_TTL_MS = 30 * 60 * 1000;
const REVIEW_LIMIT = 32;
const STAT_CACHE_LIMIT = 200000;
const BACKUP_MARGIN_BYTES = 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const reviews = new Map();
// The last hash of each tracked path, trusted only while the file keeps the same identity, size and change times.
const observedHashes = new Map();

const changed = (message = uiText('The files changed after the review. Check them again.')) => roleplayError('ROLEPLAY_RECOVERY_CHANGED', message);
const invalid = message => roleplayError('ROLEPLAY_RECOVERY_INVALID', message, 422);
const changing = () => Object.assign(roleplayError('ROLEPLAY_STORE_DAMAGED', 'The file changed while it was read.'),
    { protectedRead: { stage: 'protected-read', reason: 'file-changed', changedFields: [] } });

class DamagedContent extends Error {
    constructor(reason) {
        super(reason);
        this.reason = reason;
    }
}

function libraryFilename(scope, kind, locator) {
    if (kind === 'chat') return roleplayChatPath(scope, locator);
    if (kind === 'character') return path.join(scope.directories.characters, locator.avatar);
    return path.join(scope.directories.groups, normaliseRoleplayGroupId(locator.groupId) + '.json');
}

function relativeName(scope, filename) {
    return path.relative(scope.directories.root, filename).split(path.sep).join('/');
}

function cleanName(value) {
    return typeof value === 'string' && value.trim() ? value.trim().slice(0, 200) : null;
}

/** Parses the bytes the way protected reads do; throws DamagedContent with a reason a person can act on. */
function parseContent(kind, locator, bytes) {
    if (kind === 'chat') {
        let text;
        try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch {
            throw new DamagedContent(uiText('The chat is not valid UTF-8 text.'));
        }
        const parsed = parseChatJsonl(text);
        if (parsed.status !== 'ok') throw new DamagedContent(uiText('The chat is incomplete or is not valid chat JSONL.'));
        try { return { contentHash: roleplayParsedContentHash(parsed.records), name: null }; } catch {
            throw new DamagedContent(uiText('The chat has no valid header line.'));
        }
    }
    const id = kind === 'character' ? locator.avatar : locator.groupId;
    let content;
    try { content = roleplayEntityContent(kind, id, bytes, { storage: true }); } catch (error) {
        if (error.code === 'ROLEPLAY_SOURCE_DAMAGED') throw new DamagedContent(error.reason || uiText('The file could not be read.'));
        throw error;
    }
    const data = content.data;
    return { contentHash: content.contentHash, name: cleanName(kind === 'character' ? data.data?.name ?? data.name : data.name) };
}

function refusalProblem(error) {
    const reason = error?.protectedRead?.reason;
    if (reason === 'file-too-large') return { problem: 'too-large', reason: formatLocaleSlots(uiText('The file is larger than ${0} MB.'), Math.floor(FILE_LIMIT / 1024 / 1024)) };
    if (reason === 'unsafe-file' || reason === 'unsafe-directory') {
        return { problem: 'unsafe', reason: uiText('The file is a link or shortcut, or has more than one hard link.') };
    }
    if (error?.code === 'ROLEPLAY_STORE_DAMAGED') return { problem: 'changing', reason: uiText('The file changed while it was being checked.') };
    return { problem: 'unreadable', reason: uiText('The server could not open this file.') };
}

/** Hashes a protected file without blocking the event loop, refusing links and files that change mid-read. */
async function readObserved(filename, { collect = false, useCache = true } = {}) {
    const stat = inspectRoleplayFileStat(filename, FILE_LIMIT, { allowMissingParent: true });
    if (!stat) return null;
    const cached = observedHashes.get(filename);
    if (!collect && useCache && cached && sameRoleplayFileStat(cached.stat, stat)) {
        return { size: Number(stat.size), rawHash: cached.rawHash, physical: roleplayFilePhysical(stat), bytes: null };
    }
    const handle = await fs.promises.open(filename, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
    try {
        const opened = await handle.stat({ bigint: true });
        if (!sameRoleplayFileStat(opened, stat)) throw changing();
        const size = Number(stat.size);
        const bytes = collect ? Buffer.allocUnsafe(size) : null;
        const chunk = collect ? null : Buffer.allocUnsafe(Math.max(1, Math.min(size, READ_CHUNK)));
        const hash = crypto.createHash('sha256');
        let offset = 0;
        while (offset < size) {
            const target = bytes ?? chunk;
            const start = bytes ? offset : 0;
            const { bytesRead } = await handle.read(target, start, Math.min(READ_CHUNK, size - offset), offset);
            if (!bytesRead) break;
            hash.update(target.subarray(start, start + bytesRead));
            offset += bytesRead;
        }
        const after = await handle.stat({ bigint: true });
        const final = inspectRoleplayFileStat(filename, FILE_LIMIT, { allowMissingParent: true });
        if (offset !== size || !sameRoleplayFileStat(after, stat) || !sameRoleplayFileStat(final, after)) throw changing();
        const rawHash = hash.digest('hex');
        observedHashes.delete(filename);
        observedHashes.set(filename, { stat: after, rawHash });
        if (observedHashes.size > STAT_CACHE_LIMIT) observedHashes.delete(observedHashes.keys().next().value);
        return { size, rawHash, physical: roleplayFilePhysical(after), bytes };
    } finally {
        await handle.close();
    }
}

function journalOpen(filename) {
    try { return Boolean(readRoleplayWriteJournal(filename, { allowMissingParent: true })); } catch { return true; }
}

function normaliseFocus(focus) {
    if (focus === undefined || focus === null) return null;
    if (!focus || typeof focus !== 'object' || Array.isArray(focus)) throw invalid(uiText('The chat to review is not valid.'));
    const chat = normaliseRoleplayLocator(focus.chat);
    const groupId = chat.group ? normaliseRoleplayGroupId(focus.groupId) : null;
    return { chat, groupId };
}

function snapshot(base) {
    return withRoleplayAccount(base, null, lease => {
        const held = roleplayLease(lease);
        return {
            state: structuredClone(held.state),
            scope: { owner: held.scope.owner, directories: held.scope.directories, accountId: held.state.accountId, dataEpoch: held.state.dataEpoch },
            root: held.root,
        };
    });
}

function trackedEntries(state, scope) {
    const entries = [];
    for (const [key, entry] of Object.entries(state.paths)) {
        const resource = state.resources[entry?.instanceId];
        if (!resource || resource.status !== 'live' || resource.accountId !== state.accountId || resource.dataEpoch !== state.dataEpoch) continue;
        if (roleplayPathKey(state, resource.kind, resource.locator) !== key) continue;
        let filename;
        try { filename = libraryFilename(scope, resource.kind, resource.locator); } catch { continue; }
        entries.push({ id: entry.instanceId, key, resource, filename });
    }
    const order = { group: 0, character: 1, chat: 2 };
    return entries.sort((left, right) => order[left.resource.kind] - order[right.resource.kind]);
}

async function countUntracked(scope, state, review) {
    const tracked = new Set(Object.keys(state.paths));
    let count = 0;
    const consider = filename => {
        const found = roleplayFileLocator(scope, filename);
        if (found && !tracked.has(roleplayPathKey(state, found.kind, found.locator))) count += 1;
    };
    const list = async directory => {
        try { return await fs.promises.readdir(directory, { withFileTypes: true }); } catch { return []; }
    };
    const { characters, groups, groupChats, chats } = scope.directories;
    for (const entry of await list(characters)) if (entry.isFile() && entry.name.toLowerCase().endsWith('.png')) consider(path.join(characters, entry.name));
    for (const entry of await list(groups)) if (entry.isFile() && entry.name.endsWith('.json')) consider(path.join(groups, entry.name));
    for (const entry of await list(groupChats)) if (entry.isFile() && entry.name.endsWith('.jsonl')) consider(path.join(groupChats, entry.name));
    for (const folder of await list(chats)) {
        if (review.cancelled) return count;
        if (!folder.isDirectory()) continue;
        for (const entry of await list(path.join(chats, folder.name))) {
            if (entry.isFile() && entry.name.endsWith('.jsonl')) consider(path.join(chats, folder.name, entry.name));
        }
    }
    return count;
}

function describe(kind, locator, groupNames) {
    if (kind === 'character') return { name: roleplayAvatarOwner(locator.avatar), context: null };
    if (kind === 'group') return { name: groupNames.get(locator.groupId)?.name ?? locator.groupId, context: null };
    if (locator.group) return { name: locator.chat, context: groupNames.chatOwners.get(locator.chat) ?? null };
    return { name: locator.chat, context: roleplayAvatarOwner(locator.avatar) };
}

async function readGroupNames(entries) {
    const names = new Map();
    names.chatOwners = new Map();
    for (const { resource, filename } of entries) {
        if (resource.kind !== 'group') continue;
        try {
            const file = await readObserved(filename, { collect: true, useCache: false });
            const data = file && JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(file.bytes));
            const name = cleanName(data?.name);
            const members = Array.isArray(data?.members) ? data.members.filter(member => typeof member === 'string') : [];
            names.set(resource.locator.groupId, { name, members });
            if (name && Array.isArray(data?.chats)) for (const chat of data.chats) if (typeof chat === 'string') names.chatOwners.set(chat, name);
        } catch {
            // The group's own row reports why it cannot be read.
        }
    }
    return names;
}

function focusedEntries(entries, focus, groupNames, state) {
    const wanted = new Set([roleplayPathKey(state, 'chat', focus.chat)]);
    const avatars = new Set();
    if (focus.chat.group) {
        wanted.add(roleplayPathKey(state, 'group', { groupId: focus.groupId }));
        for (const member of groupNames.get(focus.groupId)?.members ?? []) avatars.add(member);
    } else {
        avatars.add(focus.chat.avatar);
    }
    for (const avatar of avatars) if (validRoleplayAvatar(avatar)) wanted.add(roleplayPathKey(state, 'character', { avatar }));
    return { entries: entries.filter(entry => wanted.has(entry.key)), wanted };
}

async function inspectEntry(entry, collisions, groupNames) {
    const { id, resource, filename } = entry;
    const { name, context } = describe(resource.kind, resource.locator, groupNames);
    const row = { id, kind: resource.kind, group: resource.kind === 'chat' && resource.locator.group === true, name, context, path: null, size: null };
    if (resource.busySubmission !== null) return { ...row, status: 'attention', problem: 'busy', reason: uiText('A reply or save is still using this file.') };
    if (journalOpen(filename)) return { ...row, status: 'attention', problem: 'unfinished-save', reason: uiText('A save to this file did not finish.') };
    let file;
    try { file = await readObserved(filename); } catch (error) {
        return { ...row, status: 'attention', ...refusalProblem(error) };
    }
    if (!file) return { ...row, status: 'attention', problem: 'missing', reason: uiText('The file is no longer in its folder.') };
    row.size = file.size;
    const samePhysical = isDeepStrictEqual(file.physical, resource.head.physical);
    if (samePhysical && file.rawHash === resource.head.rawHash) return { ...row, status: 'healthy' };
    const owner = collisions.get(JSON.stringify(file.physical));
    if (!samePhysical && owner && owner !== id) {
        return { ...row, status: 'attention', problem: 'moved', reason: uiText('Another tracked file was moved or renamed onto this one.') };
    }
    let content;
    if (file.rawHash === resource.head.rawHash) {
        content = { contentHash: resource.head.contentHash, name: null };
    } else {
        let full;
        try { full = await readObserved(filename, { collect: true }); } catch (error) {
            return { ...row, status: 'attention', ...refusalProblem(error) };
        }
        if (!full) return { ...row, status: 'attention', problem: 'missing', reason: uiText('The file is no longer in its folder.') };
        if (full.rawHash !== file.rawHash || !isDeepStrictEqual(full.physical, file.physical)) {
            return { ...row, status: 'attention', problem: 'changing', reason: uiText('The file changed while it was being checked.') };
        }
        try { content = parseContent(resource.kind, resource.locator, full.bytes); } catch (error) {
            if (!(error instanceof DamagedContent)) throw error;
            return { ...row, status: 'attention', problem: 'damaged', reason: error.reason };
        }
    }
    return {
        ...row,
        name: content.name ?? row.name,
        status: 'candidate',
        change: samePhysical ? 'edited' : file.rawHash === resource.head.rawHash ? 'copied' : 'replaced',
        observed: { rawHash: file.rawHash, physical: file.physical, size: file.size, contentHash: content.contentHash },
    };
}

function publicReview(review) {
    const result = {
        review: review.id,
        status: review.status,
        focus: review.focus ? { chat: review.focus.chat.chat, group: review.focus.chat.group } : null,
        progress: { ...review.progress },
        startedAt: review.startedAt,
    };
    if (review.status === 'failed') return { ...result, error: review.error };
    if (review.status !== 'ready') return result;
    const strip = ({ observed: _observed, revision: _revision, head: _head, key: _key, filename: _filename, status: _status, ...row }) => row;
    return {
        ...result,
        finishedAt: review.finishedAt,
        pending: review.pending,
        counts: { ...review.counts },
        trackedBytes: review.trackedBytes,
        candidates: [...review.candidates.values()].map(strip),
        attention: review.attention.map(strip),
        accepted: review.receipt ? structuredClone(review.receipt) : null,
    };
}

function sweepReviews() {
    const now = Date.now();
    for (const [id, review] of reviews) if (review.expires < now) {
        review.cancelled = true;
        reviews.delete(id);
    }
    while (reviews.size > REVIEW_LIMIT) {
        const [id, review] = reviews.entries().next().value;
        review.cancelled = true;
        reviews.delete(id);
    }
}

async function runReview(review, { state, scope }) {
    const all = trackedEntries(state, scope);
    const groupNames = await readGroupNames(all);
    let entries = all;
    let untracked = 0;
    if (review.focus) {
        const focused = focusedEntries(all, review.focus, groupNames, state);
        entries = focused.entries;
        if (!entries.some(entry => entry.key === roleplayPathKey(state, 'chat', review.focus.chat))) untracked = 1;
    }
    const collisions = new Map();
    for (const { id, resource } of all) collisions.set(JSON.stringify(resource.head.physical), id);
    review.progress = { checked: 0, total: entries.length };
    const counts = { tracked: entries.length, healthy: 0, candidates: 0, attention: 0, untracked: 0 };
    let trackedBytes = 0;
    for (const entry of entries) {
        if (review.cancelled) return;
        const row = await inspectEntry(entry, collisions, groupNames);
        row.path = relativeName(scope, entry.filename);
        trackedBytes += row.size ?? 0;
        if (row.status === 'healthy') counts.healthy += 1;
        else if (row.status === 'candidate') {
            counts.candidates += 1;
            review.candidates.set(entry.id, { ...row, key: entry.key, filename: entry.filename,
                revision: entry.resource.revision, head: structuredClone(entry.resource.head) });
        } else {
            counts.attention += 1;
            review.attention.push(row);
        }
        review.progress.checked += 1;
        // Yield between files so a large library never holds up chats and replies.
        await new Promise(resolve => setImmediate(resolve));
    }
    counts.untracked = review.focus ? untracked : await countUntracked(scope, state, review);
    if (review.cancelled) return;
    review.counts = counts;
    review.trackedBytes = trackedBytes;
    review.pending = state.pending ? String(state.pending.kind ?? 'save') : null;
    review.status = 'ready';
    review.finishedAt = new Date().toISOString();
}

/** Starts a read-only review of tracked files, the whole library or one chat and its cards. */
export function startRoleplayRecoveryReview(base, { focus } = {}) {
    const target = normaliseFocus(focus);
    const taken = snapshot(base);
    sweepReviews();
    for (const review of reviews.values()) {
        if (review.root === taken.root && review.status === 'running') review.cancelled = true;
    }
    const review = {
        id: crypto.randomUUID(),
        owner: base.owner,
        root: taken.root,
        accountId: taken.state.accountId,
        dataEpoch: taken.state.dataEpoch,
        focus: target,
        status: 'running',
        startedAt: new Date().toISOString(),
        finishedAt: null,
        expires: Date.now() + REVIEW_TTL_MS,
        progress: { checked: 0, total: 0 },
        candidates: new Map(),
        attention: [],
        counts: null,
        cancelled: false,
        receipt: null,
        selection: null,
        error: null,
    };
    reviews.set(review.id, review);
    review.done = runReview(review, taken).catch(error => {
        console.error('Selective Roleplay review failed:', error);
        review.status = 'failed';
        review.error = uiText('The review could not finish. Check again.');
    });
    return review;
}

function ownReview(base, id) {
    if (typeof id !== 'string' || !UUID.test(id)) throw invalid('A review is required.');
    sweepReviews();
    const review = reviews.get(id);
    if (!review || review.owner !== base.owner || review.cancelled) throw changed(uiText('This review has expired. Check the files again.'));
    return review;
}

/** Starts a review and waits briefly, so small reviews answer in one request. */
export async function beginRoleplayRecoveryReview(base, options = {}, waitMs = 1500) {
    const review = startRoleplayRecoveryReview(base, options);
    await Promise.race([review.done, delay(waitMs, undefined, { ref: false })]);
    return publicReview(review);
}

export async function readRoleplayRecoveryReview(base, id, waitMs = 0) {
    const review = ownReview(base, id);
    if (waitMs > 0 && review.status === 'running') await Promise.race([review.done, delay(waitMs, undefined, { ref: false })]);
    return publicReview(review);
}

function selection(review, select) {
    if (!Array.isArray(select) || select.length === 0) throw invalid(uiText('Choose at least one file to repair.'));
    if (select.length > review.candidates.size || select.some(id => typeof id !== 'string' || !review.candidates.has(id))
        || new Set(select).size !== select.length) {
        throw invalid(uiText('Only files this review found changed can be repaired.'));
    }
    return [...select].sort();
}

function writeBackupFile(filename, bytes, root) {
    createRoleplayDirectory(path.dirname(filename), root);
    const fd = fs.openSync(filename, 'wx', 0o600);
    try {
        let offset = 0;
        while (offset < bytes.length) offset += fs.writeSync(fd, bytes, offset, bytes.length - offset);
        fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    fsyncDirectorySync(path.dirname(filename));
}

function removeTree(target) {
    try { fs.rmSync(target, { recursive: true, force: true }); } catch (error) {
        console.error('Could not remove an unfinished repair backup:', error);
    }
}

function spaceError(needed) {
    return Object.assign(roleplayError('ROLEPLAY_RECOVERY_SPACE',
        uiText('There is not enough free space to back up the selected files. Nothing was changed.'), 507), { needed });
}

function verifyCandidate(held, review, id) {
    const { state, scope } = held;
    const candidate = review.candidates.get(id);
    const resource = state.resources[id];
    if (!resource || resource.status !== 'live' || resource.accountId !== state.accountId || resource.dataEpoch !== state.dataEpoch
        || resource.revision !== candidate.revision || !isDeepStrictEqual(resource.head, candidate.head)
        || resource.busySubmission !== null || state.paths[candidate.key]?.instanceId !== id) return null;
    const filename = libraryFilename(scope, resource.kind, resource.locator);
    if (filename !== candidate.filename || journalOpen(filename)) return null;
    let file;
    try { file = readRoleplayFile(filename, FILE_LIMIT, { allowMissingParent: true }); } catch { return null; }
    const observed = candidate.observed;
    if (!file || file.rawHash !== observed.rawHash || file.bytes.length !== observed.size || !isDeepStrictEqual(file.physical, observed.physical)) return null;
    let content;
    try { content = parseContent(resource.kind, resource.locator, file.bytes); } catch { return null; }
    if (content.contentHash !== observed.contentHash) return null;
    for (const [otherId, other] of Object.entries(state.resources)) {
        if (otherId !== id && other.status === 'live' && other.dataEpoch === state.dataEpoch && isDeepStrictEqual(other.head.physical, file.physical)) return null;
    }
    return { id, candidate, resource, filename, file, contentHash: content.contentHash };
}

/**
 * Backs up the chosen files and their tracking records, then adopts their current contents. Refuses any selection the
 * review did not offer, any file that changed since, and pending saves; it never falls back to a whole-library backup.
 */
export function acceptSelectedRoleplayChanges(base, body, { statfs = filename => fs.statfsSync(filename), afterBackupFile = null } = {}) {
    const review = ownReview(base, body?.review);
    if (review.status !== 'ready') throw changed(uiText('This review has not finished. Wait for it, then try again.'));
    const chosen = selection(review, body?.select);
    if (review.receipt) {
        if (isDeepStrictEqual(review.selection, chosen)) return structuredClone(review.receipt);
        throw changed(uiText('Files from this review were already repaired. Check them again.'));
    }
    return withRoleplayAccount(base, null, lease => {
        confirmRoleplayAccount(lease);
        const held = roleplayLease(lease);
        const { state, scope, root } = held;
        if (state.accountId !== review.accountId || state.dataEpoch !== review.dataEpoch) throw changed();
        if (state.pending) {
            throw roleplayError('ROLEPLAY_RECOVERY_PENDING', uiText('An unfinished save must be resolved first. Use \'Repair the whole library instead\' below, or reload and try again.'));
        }
        const verified = chosen.map(id => ({ id, value: verifyCandidate(held, review, id) }));
        const stale = verified.filter(item => !item.value).map(item => item.id);
        if (stale.length) throw Object.assign(changed(uiText('Some selected files changed after the review. Check them again.')), { stale });
        const files = verified.map(item => item.value);
        const bytes = files.reduce((total, file) => total + file.file.bytes.length, 0);
        const dataRoot = path.dirname(scope.directories.root);
        const manifest = Buffer.from(JSON.stringify({
            kind: 'selected-roleplay-repair',
            owner: scope.owner,
            accountId: state.accountId,
            dataEpoch: state.dataEpoch,
            stateRevision: held.persistedRevision,
            stateHash: held.stateFile.rawHash,
            createdAt: new Date().toISOString(),
            files: files.map(({ id, candidate, resource, file, contentHash }) => ({
                id,
                path: candidate.path,
                pathKey: candidate.key,
                pathEntry: structuredClone(state.paths[candidate.key]),
                previous: structuredClone(resource),
                accepted: { rawHash: file.rawHash, contentHash, physical: file.physical, size: file.bytes.length },
                change: candidate.change,
            })),
        }, null, 2));
        const needed = bytes + manifest.length + ROLEPLAY_RECOVERY_RESERVE_BYTES + BACKUP_MARGIN_BYTES;
        let available = Infinity;
        try {
            const space = statfs(dataRoot);
            available = Number(space.bavail) * Number(space.bsize);
        } catch (error) {
            if (error.code !== 'ENOSYS') throw error;
        }
        if (available < needed) throw spaceError(needed);
        const parent = path.join(dataRoot, '_roleplay-recovery', path.basename(root));
        createRoleplayDirectory(parent, dataRoot);
        for (const entry of fs.readdirSync(parent)) if (entry.startsWith('.partial-')) removeTree(path.join(parent, entry));
        const backupId = crypto.randomUUID();
        const partial = path.join(parent, '.partial-' + backupId);
        const backup = path.join(parent, 'selected-' + backupId);
        try {
            createRoleplayDirectory(partial, dataRoot);
            for (const { candidate, file } of files) {
                writeBackupFile(path.join(partial, ...candidate.path.split('/')), file.bytes, partial);
                afterBackupFile?.(candidate.path);
            }
            writeBackupFile(path.join(partial, 'manifest.json'), manifest, partial);
            fs.renameSync(partial, backup);
            fsyncDirectorySync(parent);
        } catch (error) {
            removeTree(partial);
            try { fsyncDirectorySync(parent); } catch { /* the failure below is the one to report */ }
            if (error.code === 'ENOSPC' || error.code === 'EDQUOT') throw spaceError(needed);
            throw error;
        }
        // The backup holds the bytes read above; adopt them only if every path still names that same file.
        const moved = files.filter(({ filename, file }) => {
            try { return !sameRoleplayFile(filename, file, FILE_LIMIT) || journalOpen(filename); } catch { return true; }
        }).map(file => file.id);
        if (moved.length) {
            removeTree(backup);
            throw Object.assign(changed(uiText('Some selected files changed during the repair. Nothing was changed. Check them again.')), { stale: moved });
        }
        confirmRoleplayAccount(lease);
        for (const { resource, file, contentHash } of files) {
            resource.revision += 1;
            resource.head = { rawHash: file.rawHash, contentHash, physical: file.physical, writeId: null };
        }
        saveRoleplayAccount(lease);
        confirmRoleplayAccount(lease);
        const receipt = {
            accepted: files.length,
            bytes,
            backup: path.relative(dataRoot, backup).split(path.sep).join('/'),
            acceptedAt: new Date().toISOString(),
            files: files.map(({ id, candidate }) => ({ id, kind: candidate.kind, name: candidate.name, path: candidate.path })),
        };
        review.receipt = receipt;
        review.selection = chosen;
        return structuredClone(receipt);
    });
}

/** Test seam: forget remembered hashes and reviews. */
export function resetRoleplayRecoveryReviews() {
    for (const review of reviews.values()) review.cancelled = true;
    reviews.clear();
    observedHashes.clear();
}
