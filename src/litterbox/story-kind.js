import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sanitize from 'sanitize-filename';
import { withChatFileLocks } from '../chat-file-lock.js';
import { removeStoryStudioSidecar, storyStudioSidecarPath } from '../endpoints/story-studio.js';
import { standaloneDeleted, standaloneLocator } from '../mewmory/standalone-source.js';
import {
    STANDALONE_ARCHIVE, STANDALONE_RECOVERY, readSavedMemory, refileChatMemory, stateLockPath,
} from '../mewmory/store.js';
import { roleplayError, roleplayLease } from '../roleplay-store.js';
import { StoryStudioError } from '../story-studio/errors.js';
import {
    assertManuscriptId, cleanManuscriptTitle, deleteManuscript, isManuscriptId, isOwnLorebook, listManuscripts,
    MANUSCRIPT_DEFAULT_TITLE, MANUSCRIPT_DETAILS_FILE, MANUSCRIPT_PREVIOUS_FILE, MANUSCRIPT_STORY_FILE, MANUSCRIPT_TITLE_LENGTH,
    manuscriptDirectory, manuscriptExists, manuscriptIsSaved, manuscriptTitle, readManuscriptHeader, rewriteRestoredManuscriptHeader,
} from '../story-studio/manuscripts.js';
import { copyStoryLorebook } from '../story-studio/story-lorebook.js';
import { tryWriteFileSync } from '../util.js';
import { fileOf, filesOf, plainFile, savedStories } from './chat-files.js';
import { captureItem } from './disposal.js';
import {
    annotateItemLocked, assertOriginalsUnchangedLocked, itemPathOf, originalPath, payloadIntact, payloadPath,
    readAllItems, readItem, saveRestorePlanLocked, sourceChanged,
} from './store.js';

const STORY_FILES = [MANUSCRIPT_STORY_FILE, MANUSCRIPT_PREVIOUS_FILE, MANUSCRIPT_DETAILS_FILE];
const isPlainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function storySidecar(directories, id) {
    return storyStudioSidecarPath(directories, { scope: 'standalone', chatId: id });
}

function storyFileList(directories, id) {
    const folder = manuscriptDirectory(directories, id);
    const locator = standaloneLocator(id);
    const files = [];
    let mainAssigned = false;

    for (const name of STORY_FILES) {
        const filename = path.join(folder, name);
        if (!plainFile(filename)) continue;
        files.push({ filename, role: mainAssigned ? 'leftover' : 'record' });
        mainAssigned = true;
    }

    const archive = path.join(folder, STANDALONE_ARCHIVE);
    const archiveStat = plainFile(archive);
    if (archiveStat) files.push({ filename: archive, role: 'memory-archive', extra: { locator, modified: Math.round(archiveStat.mtimeMs) } });

    const guard = path.join(folder, STANDALONE_RECOVERY);
    const guardStat = plainFile(guard);
    if (guardStat) files.push({ filename: guard, role: 'memory-guard', extra: { locator, modified: Math.round(guardStat.mtimeMs) } });

    const sidecar = storySidecar(directories, id);
    const sidecarStat = plainFile(sidecar);
    if (sidecarStat) files.push({ filename: sidecar, role: 'story-sidecar', extra: { modified: Math.round(sidecarStat.mtimeMs) } });

    return files;
}

function lorebookHasStory(bookItem, storyId) {
    const stories = bookItem?.manifest?.linked?.lorebookLinks?.stories;
    return Array.isArray(stories) && stories.some(entry => entry && entry.id === storyId);
}

function committedItemsOfKind(directories, kind) {
    return readAllItems(directories).items.filter(entry => entry.manifest.kind === kind && entry.manifest.state === 'committed');
}

function findLorebookItem(directories, { lorebookItemId = null, name = '', storyId = '' }) {
    const books = committedItemsOfKind(directories, 'lorebook');
    if (lorebookItemId) {
        const byId = books.find(entry => entry.id === lorebookItemId);
        if (byId) return byId;
    }
    if (name) {
        const byName = books.find(entry => entry.manifest.label === name || entry.manifest.origin?.name === name);
        if (byName) return byName;
    }
    if (storyId) {
        const byStory = books.find(entry => lorebookHasStory(entry, storyId));
        if (byStory) return byStory;
    }
    return null;
}

function existingLorebookName(directories, raw) {
    const clean = typeof raw === 'string' ? raw.trim() : '';
    if (!clean || !directories?.worlds) return null;
    for (const candidate of [`${sanitize(clean)}.json`, sanitize(`${clean}.json`)]) {
        if (!candidate || candidate === '.json') continue;
        if (plainFile(path.join(directories.worlds, candidate))) return path.parse(candidate).name;
    }
    return null;
}

function lorebookLinkOf(directories, id, header) {
    const raw = typeof header?.chat_metadata?.world_info === 'string' ? header.chat_metadata.world_info.trim() : '';
    if (raw) {
        const liveName = existingLorebookName(directories, raw);
        if (liveName) return { original: liveName, current: liveName };
        const kept = findLorebookItem(directories, { name: raw, storyId: id });
        return kept ? { original: raw, current: raw, lorebookItemId: kept.id } : { original: raw, current: raw };
    }
    // If the story's lorebook was already moved to the Litterbox before the story was deleted, its link is remembered there.
    const kept = findLorebookItem(directories, { storyId: id });
    return kept ? { original: kept.manifest.label, current: kept.manifest.label, lorebookItemId: kept.id } : null;
}

/** Copies one blank story and everything saved beside it into a staged Litterbox item, outside the account lock. */
export async function captureStory({ owner, directories, id, batch, operationKey }) {
    assertManuscriptId(id);
    if (!manuscriptIsSaved(directories, id)) {
        throw new StoryStudioError(404, 'STORY_NOT_FOUND', 'That story could not be found.');
    }
    const files = storyFileList(directories, id);
    if (!files.some(file => file.role === 'record')) {
        throw new StoryStudioError(404, 'STORY_NOT_FOUND', 'That story could not be found.');
    }
    const folder = manuscriptDirectory(directories, id);
    let label = MANUSCRIPT_DEFAULT_TITLE;
    try { label = manuscriptTitle(directories, id); } catch { /* fall back to default title */ }
    const header = readManuscriptHeader(path.join(folder, MANUSCRIPT_STORY_FILE), id)
        ?? readManuscriptHeader(path.join(folder, MANUSCRIPT_PREVIOUS_FILE), id);
    const storyLorebook = lorebookLinkOf(directories, id, header);

    return captureItem({
        directories, kind: 'story', label, origin: { storyId: id, operationKey: operationKey ?? null }, batch, entries: files,
        describe: item => ({
            mewmory: savedStories(item),
            ...(storyLorebook ? { linked: { storyLorebook } } : {}),
        }),
    });
}

function assertNothingMissedLocked(directories, item) {
    const id = item.manifest.origin?.storyId;
    if (!isManuscriptId(id)) return;
    for (const file of storyFileList(directories, id)) {
        if (!fileOf(item, itemPathOf(directories, file.filename))) throw sourceChanged();
    }
}

/** Checks inside the account lock that the blank story and its side files stayed identical to the staged copy. */
export function beginStoryDeleteLocked(lease, directories, item) {
    assertOriginalsUnchangedLocked(lease, item);
    assertNothingMissedLocked(directories, item);
}

/** Removes the story folder, its sidecar and stops any running Mewmory work. */
export function removeStoryFilesLocked(lease, directories, id, { owner }) {
    roleplayLease(lease);
    const removed = deleteManuscript(directories, id, { keepBackup: false });
    removeStoryStudioSidecar(directories, { scope: 'standalone', chatId: id });
    try {
        standaloneDeleted(directories, id, owner);
    } catch (error) {
        console.warn('[Meownuscript] Could not stop the Mewmory work of a deleted story:', error?.code ?? error?.message);
    }
    return removed;
}

/** Keeps deleted blank stories pointing at a lorebook after that lorebook is renamed. Returns an undo function. */
export function relinkLitterboxStoriesLocked(lease, directories, from, to) {
    roleplayLease(lease);
    const changed = [];
    for (const item of committedItemsOfKind(directories, 'story')) {
        const link = item.manifest.linked?.storyLorebook;
        if (!link || link.current !== from) continue;
        const previous = structuredClone(item.manifest.linked);
        annotateItemLocked(lease, item.id, {
            ...item.manifest.linked,
            storyLorebook: { ...link, current: to },
        });
        changed.push({ id: item.id, previous });
    }
    return () => {
        for (const entry of changed.reverse()) {
            try { annotateItemLocked(lease, entry.id, entry.previous); } catch { /* best-effort rollback */ }
        }
    };
}

/** Records the Litterbox item id on any already-deleted blank stories that still pointed at a newly deleted lorebook. */
export function noteLorebookDeletedForStoriesLocked(lease, directories, name, lorebookItemId) {
    roleplayLease(lease);
    if (!name || !lorebookItemId) return;
    for (const item of committedItemsOfKind(directories, 'story')) {
        const link = item.manifest.linked?.storyLorebook;
        if (!link || link.current !== name || link.lorebookItemId) continue;
        annotateItemLocked(lease, item.id, {
            ...item.manifest.linked,
            storyLorebook: { ...link, lorebookItemId },
        });
    }
}

/** Updates deleted blank stories when their lorebook is restored from the Litterbox. */
export function onLorebookRestoredLocked(lease, directories, bookItem, { oldName, newName, renamed }) {
    roleplayLease(lease);
    for (const item of committedItemsOfKind(directories, 'story')) {
        const link = item.manifest.linked?.storyLorebook;
        if (!link) continue;
        const matched = link.lorebookItemId === bookItem.id || (!renamed && !link.lorebookItemId && link.current === oldName);
        if (!matched) continue;
        annotateItemLocked(lease, item.id, {
            ...item.manifest.linked,
            storyLorebook: { original: link.original, current: newName },
        });
    }
}

function freeStoryId(directories, oldId) {
    if (isManuscriptId(oldId) && !manuscriptExists(directories, oldId) && !fs.existsSync(storySidecar(directories, oldId))) {
        return oldId;
    }
    for (let attempt = 0; attempt < 1000; attempt++) {
        const candidate = `ms_${crypto.randomBytes(8).toString('hex')}`;
        if (!manuscriptExists(directories, candidate) && !fs.existsSync(storySidecar(directories, candidate))) {
            return candidate;
        }
    }
    throw roleplayError('LITTERBOX_INVALID', 'Could not choose a free id for this restored story.', 409);
}

function freeStoryTitle(directories, wanted) {
    const base = cleanManuscriptTitle(wanted);
    const taken = new Set(listManuscripts(directories).map(story => story.title.toLowerCase()));
    if (!taken.has(base.toLowerCase())) return { name: base, renamedFrom: null };
    for (let n = 1; n < 10000; n++) {
        const suffix = n === 1 ? ' (restored)' : ` (restored ${n})`;
        const stem = Array.from(base).slice(0, Math.max(1, MANUSCRIPT_TITLE_LENGTH - suffix.length)).join('').trim();
        const candidate = `${stem}${suffix}`;
        if (!taken.has(candidate.toLowerCase())) return { name: candidate, renamedFrom: base };
    }
    const suffix = ` (${crypto.randomBytes(4).toString('hex')})`;
    const stem = Array.from(base).slice(0, Math.max(1, MANUSCRIPT_TITLE_LENGTH - suffix.length)).join('').trim();
    return { name: `${stem}${suffix}`, renamedFrom: base };
}

function storyFilesOf(item) {
    return filesOf(item, 'record', 'leftover');
}

function rewriteStoryJsonl(bytes, { oldId, recordId, name, worldInfo, replaceWorldInfo }) {
    const text = bytes.toString('utf8');
    const newline = text.indexOf('\n');
    const firstLine = newline < 0 ? text : text.slice(0, newline);
    const rest = newline < 0 ? '' : text.slice(newline);
    let header;
    try {
        header = JSON.parse(firstLine);
    } catch {
        return bytes;
    }
    if (!isPlainObject(header) || !isPlainObject(header.chat_metadata) || !isPlainObject(header.manuscript)) {
        return bytes;
    }
    const next = rewriteRestoredManuscriptHeader(header, {
        id: recordId,
        title: name,
        lorebook: worldInfo,
        replaceWorldInfo,
        resetTimelineId: recordId !== oldId,
    });
    return Buffer.from(`${JSON.stringify(next)}${rest}`, 'utf8');
}

function rewriteMetaJson(bytes, name) {
    try {
        const details = JSON.parse(bytes.toString('utf8'));
        if (!isPlainObject(details)) return bytes;
        return Buffer.from(JSON.stringify({ ...details, title: name }), 'utf8');
    } catch {
        return bytes;
    }
}

function rewriteSidecarJson(bytes, recordId) {
    try {
        const state = JSON.parse(bytes.toString('utf8'));
        if (!isPlainObject(state)) return bytes;
        return Buffer.from(JSON.stringify({ ...state, chatId: recordId }), 'utf8');
    } catch {
        return bytes;
    }
}

function attachStoryToLitterboxLorebookLocked(lease, directories, bookItemId, { oldId, id, title }) {
    let bookItem;
    try { bookItem = readItem(directories, bookItemId); } catch (error) {
        if (error?.code === 'LITTERBOX_ITEM_GONE') return;
        throw error;
    }
    if (bookItem.manifest.kind !== 'lorebook' || bookItem.manifest.state !== 'committed') return;
    const existing = isPlainObject(bookItem.manifest.linked?.lorebookLinks) ? bookItem.manifest.linked.lorebookLinks : {};
    const stories = Array.isArray(existing.stories)
        ? existing.stories.filter(entry => entry && entry.id !== oldId && entry.id !== id)
        : [];
    stories.push({ id, title });
    annotateItemLocked(lease, bookItem.id, {
        ...bookItem.manifest.linked,
        lorebookLinks: { ...existing, stories },
    });
}

function resolveLorebookForRestoreLocked(lease, item, { oldId, recordId, name, header }) {
    const { directories } = item;
    const saved = item.manifest.linked?.storyLorebook;
    const headerBook = typeof header?.chat_metadata?.world_info === 'string' ? header.chat_metadata.world_info.trim() : '';
    const wanted = saved?.current || headerBook || '';
    const savedBookItemId = saved?.lorebookItemId || null;

    if (!wanted && !savedBookItemId) {
        return { replaceWorldInfo: false, worldInfo: '', report: null, copyUndo: null, linkPendingBook: null };
    }

    const liveName = wanted ? existingLorebookName(directories, wanted) : null;
    if (liveName) {
        if (recordId !== oldId && isOwnLorebook(liveName, oldId)) {
            const metadata = { world_info: liveName };
            const copyUndo = copyStoryLorebook(directories, metadata, { from: oldId, to: recordId, lease });
            return {
                replaceWorldInfo: true,
                worldInfo: metadata.world_info ?? '',
                report: null,
                copyUndo,
                linkPendingBook: null,
            };
        }
        return {
            replaceWorldInfo: liveName !== headerBook,
            worldInfo: liveName,
            report: null,
            copyUndo: null,
            linkPendingBook: null,
        };
    }

    const bookItem = findLorebookItem(directories, { lorebookItemId: savedBookItemId, name: wanted, storyId: oldId });
    if (bookItem) {
        const bookName = bookItem.manifest.label;
        return {
            replaceWorldInfo: Boolean(headerBook),
            worldInfo: '',
            report: { code: 'story-lorebook-in-litterbox', name: bookName },
            copyUndo: null,
            linkPendingBook: () => attachStoryToLitterboxLorebookLocked(lease, directories, bookItem.id, { oldId, id: recordId, title: name }),
        };
    }

    return {
        replaceWorldInfo: Boolean(headerBook),
        worldInfo: '',
        report: { code: 'story-lorebook-missing', name: wanted || saved?.original || '' },
        copyUndo: null,
        linkPendingBook: null,
    };
}

function planRestoreLocked(lease, item) {
    roleplayLease(lease);
    const { label, origin } = item.manifest;
    const oldId = origin?.storyId;
    if (!isManuscriptId(oldId)) {
        throw roleplayError('LITTERBOX_INVALID', 'The saved story id is not valid.', 409);
    }
    const storyFiles = storyFilesOf(item);
    if (!storyFiles.some(file => file.role === 'record') || storyFiles.some(file => !payloadIntact(item, file))) {
        throw roleplayError('LITTERBOX_PAYLOAD_DAMAGED', `The kept copy of ${label} is damaged, so it cannot be restored.`, 409);
    }

    const recordId = freeStoryId(item.directories, oldId);
    const { name, renamedFrom } = freeStoryTitle(item.directories, label);
    const steps = [{ role: 'story', files: storyFiles.map(file => file.path) }];

    const [sidecar] = filesOf(item, 'story-sidecar');
    if (sidecar) steps.push({ role: 'story-sidecar', files: [sidecar.path] });

    const memoryFiles = filesOf(item, 'memory-guard', 'memory-archive');
    if (memoryFiles.length) steps.push({ role: 'memory', files: memoryFiles.map(file => file.path) });

    return { steps, name, renamedFrom, recordId };
}

function restoreStoryStepLocked(lease, item) {
    const { directories } = item;
    const { restore, origin, label } = item.manifest;
    const oldId = origin.storyId;

    // A story with the planned id or title may have appeared between planning and this step.
    let changedPlan = false;
    if (manuscriptExists(directories, restore.recordId) || fs.existsSync(storySidecar(directories, restore.recordId))) {
        restore.recordId = freeStoryId(directories, oldId);
        changedPlan = true;
    }
    const taken = new Set(listManuscripts(directories).map(story => story.title.toLowerCase()));
    if (taken.has(restore.name.toLowerCase())) {
        Object.assign(restore, freeStoryTitle(directories, label));
        changedPlan = true;
    }
    if (changedPlan) saveRestorePlanLocked(lease, item);

    const { recordId, name } = restore;
    const nameChanged = name !== cleanManuscriptTitle(label);
    const files = storyFilesOf(item);
    const payloads = new Map();
    for (const file of files) {
        if (!payloadIntact(item, file)) {
            throw roleplayError('LITTERBOX_PAYLOAD_DAMAGED', `The kept copy of ${label} is damaged, so it cannot be restored.`, 409);
        }
        payloads.set(path.basename(file.path), fs.readFileSync(payloadPath(item, file.path)));
    }

    const headerSource = files.find(file => path.basename(file.path) === MANUSCRIPT_STORY_FILE)
        ?? files.find(file => path.basename(file.path) === MANUSCRIPT_PREVIOUS_FILE);
    const header = headerSource ? readManuscriptHeader(payloadPath(item, headerSource.path), oldId) : null;
    const lorebook = resolveLorebookForRestoreLocked(lease, item, { oldId, recordId, name, header });

    const folder = manuscriptDirectory(directories, recordId);
    fs.mkdirSync(path.dirname(folder), { recursive: true });
    fs.mkdirSync(folder, { recursive: false });
    try {
        const mustRewriteJsonl = recordId !== oldId || nameChanged || lorebook.replaceWorldInfo;
        for (const [basename, raw] of payloads) {
            let bytes = raw;
            if (mustRewriteJsonl && (basename === MANUSCRIPT_STORY_FILE || basename === MANUSCRIPT_PREVIOUS_FILE)) {
                bytes = rewriteStoryJsonl(raw, {
                    oldId, recordId, name, worldInfo: lorebook.worldInfo, replaceWorldInfo: lorebook.replaceWorldInfo,
                });
            } else if (nameChanged && basename === MANUSCRIPT_DETAILS_FILE) {
                bytes = rewriteMetaJson(raw, name);
            }
            tryWriteFileSync(path.join(folder, basename), bytes);
        }
        lorebook.linkPendingBook?.();
    } catch (error) {
        try { fs.rmSync(folder, { recursive: true, force: true }); } finally { lorebook.copyUndo?.(); }
        throw error;
    }

    return lorebook.report ? { report: [lorebook.report] } : undefined;
}

function restoreSidecarStepLocked(item) {
    const { directories } = item;
    const { restore, origin } = item.manifest;
    const [file] = filesOf(item, 'story-sidecar');
    if (!file) return;
    if (!payloadIntact(item, file)) return { kept: true, report: [{ code: 'file-damaged', role: 'story-sidecar' }] };
    const target = storySidecar(directories, restore.recordId);
    if (fs.lstatSync(target, { throwIfNoEntry: false })) return { kept: true, report: [{ code: 'file-newer', role: 'story-sidecar' }] };
    const raw = fs.readFileSync(payloadPath(item, file.path));
    const bytes = restore.recordId === origin.storyId ? raw : rewriteSidecarJson(raw, restore.recordId);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    tryWriteFileSync(target, bytes);
}

function restoreMemoryStepLocked(item) {
    const { directories } = item;
    const { restore, origin } = item.manifest;
    const oldId = origin.storyId;
    const recordId = restore.recordId;
    const targetLocator = standaloneLocator(recordId);
    const guardFile = filesOf(item, 'memory-guard')[0] ?? null;
    const archiveFile = filesOf(item, 'memory-archive')[0] ?? null;
    const report = [];

    if (recordId === oldId) {
        const folder = manuscriptDirectory(directories, recordId);
        return withChatFileLocks([stateLockPath(directories, targetLocator)], () => {
            for (const [file, basename] of [[guardFile, STANDALONE_RECOVERY], [archiveFile, STANDALONE_ARCHIVE]]) {
                if (!file) continue;
                if (!payloadIntact(item, file)) {
                    report.push({ code: 'file-damaged', role: 'memory', name: restore.name });
                    continue;
                }
                const target = path.join(folder, basename);
                if (fs.lstatSync(target, { throwIfNoEntry: false })) {
                    report.push({ code: 'memory-newer', name: restore.name });
                    continue;
                }
                tryWriteFileSync(target, fs.readFileSync(payloadPath(item, file.path)));
            }
            return report.length ? { kept: true, report } : undefined;
        });
    }

    // When the story was restored under a fresh id, refile its memories under the new locator so both archive and recovery work.
    let saved = null;
    if (archiveFile && payloadIntact(item, archiveFile)) {
        saved = readSavedMemory(payloadPath(item, archiveFile.path), false);
    }
    if (!saved && guardFile && payloadIntact(item, guardFile)) {
        saved = readSavedMemory(payloadPath(item, guardFile.path), true);
    }
    if (!saved) {
        return { kept: true, report: [{ code: 'file-damaged', role: 'memory', name: restore.name }] };
    }
    refileChatMemory(directories, saved, targetLocator);
}

function runRestoreStepLocked(lease, item, step) {
    if (step.role === 'story') return restoreStoryStepLocked(lease, item);
    if (step.role === 'story-sidecar') return restoreSidecarStepLocked(item);
    if (step.role === 'memory') return restoreMemoryStepLocked(item);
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

export const storyKind = Object.freeze({
    planRestoreLocked,
    runRestoreStepLocked,
    finishDeleteLocked,
    putBackMissingLocked,
});
