import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sanitize from 'sanitize-filename';
import writeFileAtomic from 'write-file-atomic';
import { withChatFileLocks } from '../chat-file-lock.js';
import { STANDALONE_ARCHIVE, STANDALONE_RECOVERY, readSavedMemory, refileChatMemory, stateLockPath } from '../mewmory/store.js';
import { standaloneDeleted, standaloneLocator } from '../mewmory/standalone-source.js';
import { roleplayError, roleplayLease } from '../roleplay-store.js';
import {
    MANUSCRIPT_DETAILS_FILE, MANUSCRIPT_PREVIOUS_FILE, MANUSCRIPT_STORY_FILE, cleanManuscriptTitle, deleteManuscript, isManuscriptId, isOwnLorebook,
    listManuscripts, manuscriptDirectory, manuscriptExists, readManuscriptHeader, rewriteRestoredManuscriptHeader,
} from '../story-studio/manuscripts.js';
import { copyStoryLorebook } from '../story-studio/story-lorebook.js';
import { StoryStudioError } from '../story-studio/errors.js';
import { removeStoryStudioSidecar, storyStudioSidecarPath } from '../endpoints/story-studio.js';
import { fsyncDirectorySync } from '../util.js';
import { assertNothingMissedLocked, savedStories } from './chat-files.js';
import { captureItem } from './disposal.js';
import {
    annotateItemLocked, assertOriginalsUnchangedLocked, fileMatches, originalPath, payloadIntact, payloadPath, readAllItems,
    saveRestorePlanLocked,
} from './store.js';

const STORY_FILES = [MANUSCRIPT_STORY_FILE, MANUSCRIPT_PREVIOUS_FILE, MANUSCRIPT_DETAILS_FILE];
const MEMORY_FILES = [
    [STANDALONE_ARCHIVE, 'memory-archive'],
    [STANDALONE_RECOVERY, 'memory-guard'],
];
const TITLE_LIMIT = 200;

function plainFile(filename) {
    try {
        return fs.lstatSync(filename).isFile();
    } catch {
        return false;
    }
}

function storyMetaTitle(folder) {
    const file = path.join(folder, MANUSCRIPT_DETAILS_FILE);
    if (!plainFile(file)) return null;
    try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        return typeof parsed?.title === 'string' && parsed.title.trim() ? parsed.title.trim() : null;
    } catch {
        return null;
    }
}

function storyTitleFromFolder(folder, id) {
    try {
        const header = readManuscriptHeader(path.join(folder, MANUSCRIPT_STORY_FILE), id);
        const title = header?.manuscript?.title;
        if (typeof title === 'string' && title.trim()) return title.trim();
    } catch { /* fall back to meta.json */ }
    return storyMetaTitle(folder) || 'Untitled story';
}

function storyLorebookFromFolder(folder, id) {
    try {
        const header = readManuscriptHeader(path.join(folder, MANUSCRIPT_STORY_FILE), id);
        const book = header?.chat_metadata?.world_info;
        return typeof book === 'string' && book.trim() ? book.trim() : '';
    } catch {
        return '';
    }
}

function existingLorebookName(directories, name) {
    if (!name || typeof name !== 'string') return null;
    const trimmed = name.trim();
    if (!trimmed) return null;
    for (const candidate of [`${sanitize(trimmed)}.json`, sanitize(`${trimmed}.json`)]) {
        if (!candidate || candidate === '.json') continue;
        const full = path.join(directories.worlds, candidate);
        if (plainFile(full)) return candidate.replace(/\.json$/i, '');
    }
    return null;
}

function lorebookItemHoldingStory(directories, id) {
    const items = readAllItems(directories).items
        .filter(({ manifest }) => manifest.kind === 'lorebook' && manifest.state === 'committed');
    for (const item of items) {
        const stories = item.manifest.linked?.lorebookLinks?.stories;
        if (!Array.isArray(stories)) continue;
        if (stories.some(entry => entry?.id === id)) {
            return {
                original: item.manifest.label || '',
                current: item.manifest.label || '',
                lorebookItemId: item.manifest.id,
            };
        }
    }
    return null;
}

function listFilesForStory(directories, id) {
    const folder = manuscriptDirectory(directories, id);
    const locator = standaloneLocator(id);
    const entries = [];
    let hasMain = false;
    for (const name of STORY_FILES) {
        const full = path.join(folder, name);
        if (!plainFile(full)) continue;
        const role = !hasMain ? 'record' : 'leftover';
        hasMain = true;
        entries.push({ filename: full, role });
    }
    for (const [name, role] of MEMORY_FILES) {
        const full = path.join(folder, name);
        if (!plainFile(full)) continue;
        entries.push({ filename: full, role, extra: { locator, modified: fs.statSync(full).mtimeMs } });
    }
    const sidecar = storyStudioSidecarPath(directories, { scope: 'standalone', chatId: id });
    if (plainFile(sidecar)) {
        entries.push({ filename: sidecar, role: 'story-sidecar', extra: { modified: fs.statSync(sidecar).mtimeMs } });
    }
    return entries;
}

function manuscriptsRoot(directories) {
    return path.dirname(manuscriptDirectory(directories, 'ms_0000000000000000'));
}

function tempStoryFolder(directories, itemId) {
    return path.join(manuscriptsRoot(directories), `.restoring-${itemId}`);
}

function cleanupTempFolder(directories, itemId) {
    fs.rmSync(tempStoryFolder(directories, itemId), { recursive: true, force: true });
}

function bytesSha256(data) {
    return crypto.createHash('sha256').update(data).digest('hex');
}

function fileSha256(filePath) {
    if (!plainFile(filePath)) return null;
    try {
        return bytesSha256(fs.readFileSync(filePath));
    } catch {
        return null;
    }
}

function folderMatchesPlan(folder, expectedFiles) {
    if (!expectedFiles || typeof expectedFiles !== 'object') return false;
    const entries = Object.entries(expectedFiles);
    if (!entries.length) return false;
    try {
        if (!fs.statSync(folder).isDirectory()) return false;
    } catch {
        return false;
    }
    return entries.every(([name, digest]) => fileSha256(path.join(folder, name)) === digest);
}

/** Captures a blank story folder, sidecar, and Mewmory files into a staged Litterbox item before deletion. */
export async function captureStory({ owner, directories, id, batch, operationKey }) {
    if (!isManuscriptId(id)) throw new StoryStudioError(400, 'STORY_STUDIO_BAD_ID', 'This story reference is not valid.');
    if (!manuscriptExists(directories, id)) throw new StoryStudioError(404, 'STORY_STUDIO_NOT_FOUND', 'This story was not found.');
    const folder = manuscriptDirectory(directories, id);
    const label = storyTitleFromFolder(folder, id);
    const entries = listFilesForStory(directories, id);
    if (!entries.some(entry => entry.role === 'record')) {
        throw new StoryStudioError(404, 'STORY_STUDIO_NOT_FOUND', 'This story was not found.');
    }
    const lorebook = storyLorebookFromFolder(folder, id);
    const fromLitterbox = lorebook ? null : lorebookItemHoldingStory(directories, id);
    const storyLorebook = lorebook
        ? { original: lorebook, current: lorebook }
        : fromLitterbox;

    return captureItem({
        owner,
        directories,
        kind: 'story',
        label,
        origin: { storyId: id, ...(operationKey ? { operationKey } : {}) },
        batch,
        entries,
        describe: item => ({
            mewmory: savedStories(item),
            ...(storyLorebook ? { linked: { storyLorebook } } : {}),
        }),
    });
}

export function beginStoryDeleteLocked(lease, directories, item) {
    roleplayLease(lease);
    const id = item.manifest.origin?.storyId;
    assertOriginalsUnchangedLocked(lease, item);
    assertNothingMissedLocked(lease, item, listFilesForStory(directories, id));
}

export function removeStoryFilesLocked(lease, directories, id, { owner, keepBackup = false } = {}) {
    roleplayLease(lease);
    const removed = deleteManuscript(directories, id, { keepBackup });
    removeStoryStudioSidecar(directories, { scope: 'standalone', chatId: id });
    try {
        standaloneDeleted(directories, id, owner);
    } catch (error) {
        console.warn('[Meownuscript] Could not stop the Mewmory work of a deleted story:', error?.code ?? error?.message);
    }
    return removed;
}

/** Keeps deleted blank stories' lorebook links up to date when a live lorebook is renamed. */
export function relinkLitterboxStoriesLocked(lease, directories, from, to) {
    roleplayLease(lease);
    if (!from || !to || from === to) return () => {};
    const changed = [];
    for (const item of readAllItems(directories).items) {
        if (item.manifest.kind !== 'story' || item.manifest.state !== 'committed') continue;
        const link = item.manifest.linked?.storyLorebook;
        if (!link || link.current !== from) continue;
        const previous = { ...link };
        annotateItemLocked(lease, item.manifest.id, { storyLorebook: { ...link, current: to } });
        changed.push({ id: item.manifest.id, previous });
    }
    return () => {
        for (const { id, previous } of changed) {
            try {
                annotateItemLocked(lease, id, { storyLorebook: previous });
            } catch { /* best effort rollback */ }
        }
    };
}

/** Records the Litterbox item id of a deleted lorebook on any blank story already waiting in the Litterbox. */
export function noteLorebookDeletedForStoriesLocked(lease, directories, name, lorebookItemId) {
    roleplayLease(lease);
    if (!name || !lorebookItemId) return;
    for (const item of readAllItems(directories).items) {
        if (item.manifest.kind !== 'story' || item.manifest.state !== 'committed') continue;
        const link = item.manifest.linked?.storyLorebook;
        if (!link || link.current !== name) continue;
        annotateItemLocked(lease, item.manifest.id, { storyLorebook: { ...link, lorebookItemId } });
    }
}

/** Updates deleted blank stories in the Litterbox when the lorebook they linked is restored. */
export function onLorebookRestoredLocked(lease, directories, lorebookItem, { oldName, newName, renamed }) {
    roleplayLease(lease);
    const bookId = lorebookItem.manifest.id;
    for (const item of readAllItems(directories).items) {
        if (item.manifest.kind !== 'story' || item.manifest.state !== 'committed') continue;
        const link = item.manifest.linked?.storyLorebook;
        if (!link) continue;
        const byId = link.lorebookItemId && link.lorebookItemId === bookId;
        const byName = !link.lorebookItemId && !renamed && link.current === oldName;
        if (!byId && !byName) continue;
        const next = { original: link.original, current: newName };
        annotateItemLocked(lease, item.manifest.id, { storyLorebook: next });
    }
}

function freeStoryId(directories, preferred) {
    if (isManuscriptId(preferred) && !manuscriptExists(directories, preferred)) return preferred;
    for (let attempt = 0; attempt < 32; attempt++) {
        const candidate = `ms_${crypto.randomBytes(8).toString('hex')}`;
        if (!manuscriptExists(directories, candidate)) return candidate;
    }
    throw roleplayError(500, 'LITTERBOX_FAILED', 'Could not choose a new story id.');
}

function freeStoryTitle(directories, wanted) {
    const cleaned = cleanManuscriptTitle(wanted);
    const taken = new Set(listManuscripts(directories).map(story => story.title.toLowerCase()));
    if (!taken.has(cleaned.toLowerCase())) return { name: cleaned, renamedFrom: null };
    for (let n = 1; n < 10_000; n++) {
        const suffix = n === 1 ? ' (restored)' : ` (restored ${n})`;
        const head = cleaned.slice(0, Math.max(1, TITLE_LIMIT - suffix.length)).trimEnd();
        const candidate = `${head}${suffix}`;
        if (!taken.has(candidate.toLowerCase())) return { name: candidate, renamedFrom: cleaned };
    }
    throw roleplayError(500, 'LITTERBOX_FAILED', 'Could not choose a new story title.');
}

function findLorebookInLitterbox(directories, { lorebookItemId, name }) {
    const items = readAllItems(directories).items
        .filter(({ manifest }) => manifest.kind === 'lorebook' && manifest.state === 'committed');
    if (lorebookItemId) {
        const byId = items.find(({ manifest }) => manifest.id === lorebookItemId);
        if (byId) return byId;
    }
    if (name) {
        return items.find(({ manifest }) => manifest.label === name) ?? null;
    }
    return null;
}

function attachStoryToLitterboxLorebookLocked(lease, directories, lorebookItemId, { oldId, recordId, title }) {
    const book = readAllItems(directories).items
        .find(({ manifest }) => manifest.id === lorebookItemId && manifest.kind === 'lorebook' && manifest.state === 'committed');
    if (!book) return;
    const links = book.manifest.linked?.lorebookLinks && typeof book.manifest.linked.lorebookLinks === 'object'
        ? { ...book.manifest.linked.lorebookLinks }
        : {};
    const stories = Array.isArray(links.stories) ? [...links.stories] : [];
    const filtered = stories.filter(entry => entry?.id !== oldId && entry?.id !== recordId);
    filtered.push({ id: recordId, title });
    annotateItemLocked(lease, lorebookItemId, { lorebookLinks: { ...links, stories: filtered } });
}

function rewriteJsonlBuffer(sourcePath, { id, title, lorebook, resetTimelineId, timelineId }) {
    const raw = fs.readFileSync(sourcePath, 'utf8');
    const newline = raw.indexOf('\n');
    const first = newline === -1 ? raw : raw.slice(0, newline);
    const rest = newline === -1 ? '' : raw.slice(newline);
    const header = JSON.parse(first);
    const updated = rewriteRestoredManuscriptHeader(header, { id, title, lorebook, replaceWorldInfo: true, resetTimelineId, timelineId });
    return Buffer.from(`${JSON.stringify(updated)}${rest}`, 'utf8');
}

function prepareStoryBuffers(item, { oldId, recordId, name, lorebook, timelineId }) {
    const idChanged = recordId !== oldId;
    const storyFiles = item.manifest.files.filter(file => file.role === 'record' || file.role === 'leftover');
    const prepared = [];
    for (const file of storyFiles) {
        const base = path.basename(file.path);
        const source = payloadPath(item, file.path);
        let bytes;
        if (base === MANUSCRIPT_STORY_FILE || base === MANUSCRIPT_PREVIOUS_FILE) {
            const rawHeader = readManuscriptHeader(source, oldId);
            const currentBook = typeof rawHeader?.chat_metadata?.world_info === 'string' ? rawHeader.chat_metadata.world_info : '';
            const currentTitle = typeof rawHeader?.manuscript?.title === 'string' ? rawHeader.manuscript.title : '';
            const needsRewrite = idChanged || currentTitle !== name || currentBook !== lorebook;
            bytes = needsRewrite
                ? rewriteJsonlBuffer(source, { id: recordId, title: name, lorebook, resetTimelineId: idChanged, timelineId })
                : fs.readFileSync(source);
        } else if (base === MANUSCRIPT_DETAILS_FILE) {
            const parsed = JSON.parse(fs.readFileSync(source, 'utf8'));
            if (parsed.title !== name) {
                bytes = Buffer.from(`${JSON.stringify({ ...parsed, title: name }, null, 2)}\n`, 'utf8');
            } else {
                bytes = fs.readFileSync(source);
            }
        } else {
            bytes = fs.readFileSync(source);
        }
        prepared.push({ name: base, bytes, sha256: bytesSha256(bytes) });
    }
    return prepared;
}

function mainPayloadHeader(item) {
    const main = item.manifest.files.find(file => path.basename(file.path) === MANUSCRIPT_STORY_FILE)
        ?? item.manifest.files.find(file => file.role === 'record');
    if (!main) return null;
    try {
        return readManuscriptHeader(payloadPath(item, main.path), item.manifest.origin?.storyId);
    } catch {
        return null;
    }
}

function planRestoreLocked(lease, item) {
    roleplayLease(lease);
    if (!item.manifest.files.every(file => payloadIntact(item, file))) {
        throw roleplayError('LITTERBOX_PAYLOAD_DAMAGED', 'The copy in the Litterbox is damaged.', 409);
    }
    const oldId = item.manifest.origin?.storyId;
    const recordId = freeStoryId(item.directories, oldId);
    const { name, renamedFrom } = freeStoryTitle(item.directories, item.manifest.label || 'Untitled story');
    const hasSidecar = item.manifest.files.some(file => file.role === 'story-sidecar');
    const hasMemory = item.manifest.files.some(file => file.role === 'memory-archive' || file.role === 'memory-guard');
    const steps = [{ role: 'story', path: item.manifest.files.find(file => file.role === 'record')?.path || '' }];
    if (hasSidecar) steps.push({ role: 'story-sidecar', path: item.manifest.files.find(file => file.role === 'story-sidecar').path });
    if (hasMemory) steps.push({ role: 'memory', path: item.manifest.files.find(file => file.role === 'memory-archive' || file.role === 'memory-guard').path });
    return {
        recordId,
        name,
        renamedFrom,
        timelineId: recordId !== oldId ? `timeline_${crypto.randomUUID()}` : null,
        steps,
    };
}

function removeOwnCopiedLorebook(directories, copiedLorebook) {
    if (!copiedLorebook?.name || !copiedLorebook?.sha256) return;
    const bookPath = path.join(directories.worlds, `${copiedLorebook.name}.json`);
    if (fileSha256(bookPath) === copiedLorebook.sha256) {
        fs.rmSync(bookPath, { force: true });
    }
}

function restoreStoryStepLocked(lease, item) {
    const { directories } = item;
    const { restore } = item.manifest;
    const oldId = item.manifest.origin?.storyId;
    const itemId = item.manifest.id;
    const tempFolder = tempStoryFolder(directories, itemId);

    // Clean up any leftover temporary folder from a previous cut-off attempt.
    cleanupTempFolder(directories, itemId);

    // If a previous attempt already atomically renamed our exact folder into place before the step was recorded, recognise it and move on without duplicating.
    const plannedFolder = manuscriptDirectory(directories, restore.recordId);
    if (restore.storyPlan && folderMatchesPlan(plannedFolder, restore.storyPlan.files)) {
        if (restore.storyPlan.pendingBookId) {
            attachStoryToLitterboxLorebookLocked(lease, directories, restore.storyPlan.pendingBookId, {
                oldId,
                recordId: restore.recordId,
                title: restore.name,
            });
        }
        return restore.storyPlan.report ?? [];
    }

    // Re-check for clashes that appeared between planning and running (only when the slot isn't already our own restored folder).
    const existingPlanBook = restore.storyPlan?.copiedLorebook ?? null;
    if (manuscriptExists(directories, restore.recordId)) {
        removeOwnCopiedLorebook(directories, existingPlanBook);
        restore.recordId = freeStoryId(directories, oldId);
        if (restore.recordId !== oldId) restore.timelineId = `timeline_${crypto.randomUUID()}`;
        restore.storyPlan = null;
    }
    const taken = new Set(listManuscripts(directories).map(story => story.title.toLowerCase()));
    if (taken.has(restore.name.toLowerCase())) {
        const next = freeStoryTitle(directories, item.manifest.label || restore.name);
        restore.name = next.name;
        restore.renamedFrom = next.renamedFrom;
        restore.storyPlan = null;
    }
    if (restore.recordId !== oldId && !restore.timelineId) {
        restore.timelineId = `timeline_${crypto.randomUUID()}`;
    }

    const recordId = restore.recordId;
    const name = restore.name;
    const idChanged = recordId !== oldId;
    const folder = manuscriptDirectory(directories, recordId);

    // Resolve the linked lorebook.
    const link = item.manifest.linked?.storyLorebook ?? null;
    const header = mainPayloadHeader(item);
    const headerBook = typeof header?.chat_metadata?.world_info === 'string' ? header.chat_metadata.world_info.trim() : '';
    const wantedBook = link?.current || headerBook || '';
    const report = [];
    let finalLorebook = '';
    let undoLorebook = null;
    let copiedLorebook = null;
    let pendingBookId = null;

    const priorBook = restore.storyPlan?.copiedLorebook ?? null;
    const priorBookPath = priorBook?.name ? path.join(directories.worlds, `${priorBook.name}.json`) : null;
    if (priorBook && priorBookPath && fileSha256(priorBookPath) === priorBook.sha256) {
        // Reuse the exact copied own lorebook from an earlier cut-off attempt before rename.
        finalLorebook = priorBook.name;
        copiedLorebook = priorBook;
    } else if (wantedBook) {
        const liveBook = existingLorebookName(directories, wantedBook);
        if (liveBook) {
            if (idChanged && isOwnLorebook(liveBook, oldId)) {
                const cloneMeta = { world_info: liveBook };
                undoLorebook = copyStoryLorebook(directories, cloneMeta, { from: oldId, to: recordId, lease });
                finalLorebook = cloneMeta.world_info || '';
                if (finalLorebook) {
                    const digest = fileSha256(path.join(directories.worlds, `${finalLorebook}.json`));
                    if (digest) copiedLorebook = { name: finalLorebook, sha256: digest };
                }
            } else {
                finalLorebook = liveBook;
            }
        } else {
            const inBox = findLorebookInLitterbox(directories, { lorebookItemId: link?.lorebookItemId, name: wantedBook });
            if (inBox) {
                pendingBookId = inBox.manifest.id;
                report.push({ code: 'story-lorebook-in-litterbox', name: inBox.manifest.label || wantedBook });
            } else {
                report.push({ code: 'story-lorebook-missing', name: wantedBook });
            }
        }
    }

    const prepared = prepareStoryBuffers(item, { oldId, recordId, name, lorebook: finalLorebook, timelineId: restore.timelineId });
    const expectedFiles = Object.fromEntries(prepared.map(entry => [entry.name, entry.sha256]));

    // Record the deterministic plan (file digests + copied lorebook + pending link) BEFORE moving the folder into place.
    restore.storyPlan = { files: expectedFiles, copiedLorebook, pendingBookId, report };
    saveRestorePlanLocked(lease, item);

    try {
        fs.mkdirSync(manuscriptsRoot(directories), { recursive: true });
        fs.mkdirSync(tempFolder, { recursive: false });
        for (const entry of prepared) {
            fs.writeFileSync(path.join(tempFolder, entry.name), entry.bytes);
        }
        fsyncDirectorySync(tempFolder);
        // Atomic rename into the live story slot so a half-written folder can never appear in listManuscripts.
        fs.renameSync(tempFolder, folder);
        fsyncDirectorySync(manuscriptsRoot(directories));
        if (pendingBookId) {
            attachStoryToLitterboxLorebookLocked(lease, directories, pendingBookId, { oldId, recordId, title: name });
        }
    } catch (error) {
        cleanupTempFolder(directories, itemId);
        if (!folderMatchesPlan(folder, expectedFiles)) {
            undoLorebook?.();
        }
        throw error;
    }

    return report;
}

function placePlainFile(item, file, target, newerCode, name) {
    if (fileMatches(target, file)) return [];
    if (!payloadIntact(item, file)) return [{ code: 'file-damaged', role: file.role }];
    if (plainFile(target)) return [{ code: newerCode, name }];
    fs.mkdirSync(path.dirname(target), { recursive: true });
    writeFileAtomic.sync(target, fs.readFileSync(payloadPath(item, file.path)));
    if (Number.isFinite(file.modified)) {
        try {
            const stamp = new Date(file.modified);
            fs.utimesSync(target, stamp, stamp);
        } catch { /* ignore timestamp error */ }
    }
    return [];
}

function restoreSidecarStepLocked(item) {
    const file = item.manifest.files.find(entry => entry.role === 'story-sidecar');
    if (!file) return [];
    const oldId = item.manifest.origin?.storyId;
    const { recordId, name } = item.manifest.restore;
    const source = payloadPath(item, file.path);
    const target = storyStudioSidecarPath(item.directories, { scope: 'standalone', chatId: recordId });
    if (recordId === oldId) {
        return placePlainFile(item, file, target, 'file-newer', name);
    }
    if (!payloadIntact(item, file)) return [{ code: 'file-damaged', role: file.role }];
    const parsed = JSON.parse(fs.readFileSync(source, 'utf8'));
    const bytes = Buffer.from(JSON.stringify({ ...parsed, chatId: recordId }, null, 2), 'utf8');
    if (fileSha256(target) === bytesSha256(bytes)) return [];
    if (plainFile(target)) return [{ code: 'file-newer', name }];
    fs.mkdirSync(path.dirname(target), { recursive: true });
    writeFileAtomic.sync(target, bytes);
    return [];
}

function refiledMatches(existing, saved, recordId) {
    if (!existing || !saved) return false;
    return existing.storyId === saved.storyId
        && existing.locator?.standalone === true
        && existing.locator?.chat === recordId
        && existing.revision === (saved.revision ?? 0) + 1
        && (existing.records?.length ?? 0) === (saved.records?.length ?? 0);
}

function restoreMemoryStepLocked(item) {
    const oldId = item.manifest.origin?.storyId;
    const { recordId, name } = item.manifest.restore;
    const folder = manuscriptDirectory(item.directories, recordId);
    const archiveFile = item.manifest.files.find(entry => entry.role === 'memory-archive');
    const guardFile = item.manifest.files.find(entry => entry.role === 'memory-guard');
    if (!archiveFile && !guardFile) return [];
    const locator = standaloneLocator(recordId);
    const report = [];

    if (recordId === oldId) {
        withChatFileLocks([stateLockPath(item.directories, locator)], () => {
            if (guardFile) {
                report.push(...placePlainFile(item, guardFile, path.join(folder, STANDALONE_RECOVERY), 'memory-newer', name));
            }
            if (archiveFile) {
                report.push(...placePlainFile(item, archiveFile, path.join(folder, STANDALONE_ARCHIVE), 'memory-newer', name));
            }
        });
        return report;
    }

    // Story restored with a fresh id: refile Mewmory state under the new standalone locator.
    // refileChatMemory acquires stateLockPath itself, so do not nest withChatFileLocks here.
    const saved = archiveFile ? readSavedMemory(payloadPath(item, archiveFile.path), false) : null;
    if (saved) {
        const target = path.join(folder, STANDALONE_ARCHIVE);
        const existing = plainFile(target) ? readSavedMemory(target, false) : null;
        if (refiledMatches(existing, saved, recordId)) return [];
        if (plainFile(target)) return [{ code: 'memory-newer', name }];
        refileChatMemory(item.directories, saved, locator);
        return [];
    }
    if (guardFile) {
        withChatFileLocks([stateLockPath(item.directories, locator)], () => {
            const savedGuard = readSavedMemory(payloadPath(item, guardFile.path), true);
            if (!savedGuard) return;
            const target = path.join(folder, STANDALONE_RECOVERY);
            const bytes = Buffer.from(JSON.stringify({ ...savedGuard, locator }, null, 2), 'utf8');
            if (fileSha256(target) === bytesSha256(bytes)) return;
            if (plainFile(target)) {
                report.push({ code: 'memory-newer', name });
                return;
            }
            writeFileAtomic.sync(target, bytes);
        });
    }
    return report;
}

function runRestoreStepLocked(lease, item, step) {
    roleplayLease(lease);
    if (step.role === 'story') return { report: restoreStoryStepLocked(lease, item) };
    if (step.role === 'story-sidecar') return { report: restoreSidecarStepLocked(item) };
    if (step.role === 'memory') return { report: restoreMemoryStepLocked(item) };
    return { report: [] };
}

function finishDeleteLocked(lease, item) {
    roleplayLease(lease);
    const id = item.manifest.origin?.storyId;
    for (const file of item.manifest.files) {
        fs.rmSync(originalPath(item, file.path), { force: true });
    }
    if (isManuscriptId(id)) {
        fs.rmSync(manuscriptDirectory(item.directories, id), { recursive: true, force: true });
        try {
            standaloneDeleted(item.directories, id, item.owner);
        } catch (error) {
            console.warn('[Meownuscript] Could not stop the Mewmory work of a deleted story:', error?.code ?? error?.message);
        }
    }
}

function putBackMissingLocked(lease, item) {
    roleplayLease(lease);
    for (const file of item.manifest.files) {
        const target = originalPath(item, file.path);
        if (plainFile(target)) continue;
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.copyFileSync(payloadPath(item, file.path), target);
    }
}

function purgeEffectsLocked(lease, item) {
    roleplayLease(lease);
    cleanupTempFolder(item.directories, item.manifest.id);
}

export const storyKind = {
    planRestoreLocked,
    runRestoreStepLocked,
    finishDeleteLocked,
    putBackMissingLocked,
    purgeEffectsLocked,
};
