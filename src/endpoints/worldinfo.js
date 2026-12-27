import fs from 'node:fs';
import path from 'node:path';

import express from 'express';
import sanitize from 'sanitize-filename';
import _ from 'lodash';
import { tryParse, tryWriteFileSync } from '../util.js';
import { removeSourceMemory, renameWorldMemory } from '../mewmory/store.js';
import { authoringRoute, deleteAuthoringFileLocked, readAuthoringFileLocked, writeAuthoringFileLocked } from '../authoring-store.js';
import { readRoleplayFile } from '../roleplay-store.js';
import { assertNativeMediaTargetIdle } from '../generation/media-jobs.js';
import { fsyncDirectorySync } from '../util.js';
import { migrateLegacyWorldNames } from '../legacy-name-migration.js';
import {
    appendWorldInfoCommit, deleteWorldInfoHistory, mergeWorldInfoHistory, newWorldInfoHistory,
    readWorldInfoHistory, renameWorldInfoHistory, validateWorldInfoHistory, worldInfoHistoryPath, worldInfoRevision, writeWorldInfoHistory,
} from '../world-info-history.js';
import { sanitizeHealthPrefs } from '../../public/scripts/neconyan-lorebook-health.js';
import { parseSavedWorldInfo } from '../world-info-file.js';
import { relinkNotebookLorebooksLocked } from '../notebooks/lorebook-links.js';
import { notifyNotebookChanged } from '../notebooks/events.js';
import { LITTERBOX_KIND_HOOKS, noteLorebookDeletedForStoriesLocked, relinkLitterboxStoriesLocked } from '../litterbox/kinds.js';
import { disposalOf, moveToLitterboxLocked, sendLitterboxError } from '../litterbox/disposal.js';
import { noteDeletedForGoodLocked } from '../litterbox/purge.js';
import { isValidNaturalChooserRequest, requestNaturalChoice, resolveNaturalModel, updateNaturalDecisionKey } from '../generation/world-info-natural.js';

const WORLD_INFO_EXTENSION = '.json';

/** Tells open Notebooks their lorebook links changed, once the account lock is released. */
function announceNotebookChanges(request, report) {
    const owner = request.user?.profile?.handle;
    if (!owner || !report?.notebooks?.length) return;
    setImmediate(() => {
        for (const notebookId of report.notebooks) notifyNotebookChanged({ owner, notebookId, kind: 'lore-links' });
    });
}
// Neconyan divergence: canonical World Info filenames are UTF-8 bounded and written through the fork's safe persistence path.
const MAX_FILENAME_BYTES = 255;
const ATOMIC_WRITE_SUFFIX_BYTES = 16;

function truncateUtf8(value, maxBytes) {
    let result = '';
    let bytes = 0;
    for (const character of value) {
        const characterBytes = Buffer.byteLength(character);
        if (bytes + characterBytes > maxBytes) {
            break;
        }
        result += character;
        bytes += characterBytes;
    }
    return result;
}

/**
 * Gets the canonical filename for a World Info name.
 * @param {string} name World Info name
 * @returns {string} Canonical JSON filename
 */
export function getWorldInfoFilename(name) {
    const worldName = getWorldInfoName(name);
    return worldName ? `${worldName}${WORLD_INFO_EXTENSION}` : '';
}

/**
 * Gets the canonical persisted name for a World Info name.
 * @param {string} name World Info name
 * @returns {string} Canonical World Info name
 */
export function getWorldInfoName(name) {
    const sanitizedName = sanitize(String(name ?? ''));
    return truncateUtf8(sanitizedName, MAX_FILENAME_BYTES - Buffer.byteLength(WORLD_INFO_EXTENSION) - ATOMIC_WRITE_SUFFIX_BYTES);
}

function getLegacyWorldInfoFilename(name) {
    return sanitize(`${String(name ?? '')}${WORLD_INFO_EXTENSION}`);
}

/** The two file names a World Info name can be saved under, in the order they are looked up. */
export function getWorldInfoFilenameCandidates(name) {
    return [getLegacyWorldInfoFilename(name), getWorldInfoFilename(name)];
}

export function getExistingWorldInfoFilename(directories, name, { followSymlinks = true } = {}) {
    const exists = filename => {
        if (!filename) return false;
        const filePath = path.join(directories.worlds, filename);
        return followSymlinks ? fs.existsSync(filePath) : Boolean(fs.lstatSync(filePath, { throwIfNoEntry: false }));
    };
    for (const filename of getWorldInfoFilenameCandidates(name)) {
        if (exists(filename)) return filename;
    }

    return null;
}

function writeWorldInfoFile(filePath, data, lease = null) {
    if (lease) return writeAuthoringFileLocked(lease, filePath, data);
    const canUseAtomicSuffix = Buffer.byteLength(path.basename(filePath)) + ATOMIC_WRITE_SUFFIX_BYTES <= MAX_FILENAME_BYTES;
    if (canUseAtomicSuffix) {
        tryWriteFileSync(filePath, data);
        return;
    }

    const tempDirectory = fs.mkdtempSync(path.join(path.dirname(filePath), '.wi-write-'));
    const tempPath = path.join(tempDirectory, 'new');
    const backupPath = path.join(tempDirectory, 'old');
    let preserveTempDirectory = false;
    try {
        fs.writeFileSync(tempPath, data, 'utf8');
        try {
            fs.renameSync(tempPath, filePath);
        } catch (error) {
            if (!fs.existsSync(filePath)) {
                throw error;
            }
            fs.renameSync(filePath, backupPath);
            try {
                fs.renameSync(tempPath, filePath);
            } catch (replacementError) {
                try {
                    fs.renameSync(backupPath, filePath);
                } catch (rollbackError) {
                    preserveTempDirectory = true;
                    throw new AggregateError([replacementError, rollbackError], `Failed to replace or restore ${filePath}`);
                }
                throw replacementError;
            }
        }
    } finally {
        if (!preserveTempDirectory) {
            fs.rmSync(tempDirectory, { recursive: true, force: true });
        }
    }
}

// Neconyan: retain the recovery snapshots before replacing a book, and restore the history on a failed write.
function writeWorldInfoWithHistory(filePath, data, history, lease) {
    const previous = readWorldInfoHistory(filePath, lease);
    writeWorldInfoHistory(filePath, history, lease);
    try {
        writeWorldInfoFile(filePath, data, lease);
    } catch (error) {
        if (previous) writeWorldInfoHistory(filePath, previous, lease);
        else deleteWorldInfoHistory(filePath, lease);
        throw error;
    }
}

/**
 * Validates the minimum native World Info shape required by the editor and scanner.
 * @param {unknown} data World Info data
 * @returns {boolean} Whether the data has a usable entries object
 */
export function isValidWorldInfoData(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        return false;
    }

    const entries = data.entries;
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) {
        return false;
    }

    return Object.values(entries).every(entry => entry && typeof entry === 'object' && !Array.isArray(entry));
}

/**
 * Reads a World Info file and returns its contents
 * @param {import('../users.js').UserDirectoryList} directories User directories
 * @param {string} worldInfoName Name of the World Info file
 * @param {boolean} allowDummy If true, returns an empty object if the file doesn't exist
 * @returns {object} World Info file contents
 */
export function readWorldInfoFile(directories, worldInfoName, allowDummy) {
    const dummyObject = allowDummy ? { entries: {} } : null;

    if (!worldInfoName) {
        return dummyObject;
    }

    const filename = getExistingWorldInfoFilename(directories, worldInfoName);
    if (!filename) {
        console.error(`World info file ${getWorldInfoFilename(worldInfoName)} doesn't exist.`);
        return dummyObject;
    }
    const pathToWorldInfo = path.join(directories.worlds, filename);

    const worldInfoText = readRoleplayFile(pathToWorldInfo, 32 * 1024 * 1024)?.bytes.toString('utf8');
    return parseSavedWorldInfo(worldInfoText);
}

export const router = express.Router();

// Neconyan: synchronous revision checks and writes keep native authoring operations from interleaving.
router.post('/history', authoringRoute((request, response, lease) => {
    const { name, action = 'get', revision, headCommitId, message, commitId } = request.body ?? {};
    if (typeof name !== 'string' || !name || !['get', 'commit', 'restore', 'lint'].includes(action)) return response.sendStatus(400);
    try {
        const filename = getExistingWorldInfoFilename(request.user.directories, name);
        if (!filename) return response.sendStatus(404);
        const bookPath = path.join(request.user.directories.worlds, filename);
        if (action === 'commit' || action === 'restore') assertNativeMediaTargetIdle(lease, { kind: 'lorebook', id: filename });
        let data = parseSavedWorldInfo(readAuthoringFileLocked(lease, bookPath).bytes.toString('utf8'));
        let history = readWorldInfoHistory(bookPath, lease) ?? newWorldInfoHistory();
        if (action === 'lint') {
            // Health check choices live beside the commits so .stproj exports carry them as workspace.lintPrefs.
            const lintPrefs = sanitizeHealthPrefs(request.body.lintPrefs);
            history = { ...history };
            delete history.lintPrefs;
            if (lintPrefs && (lintPrefs.ignoredSignatures.length || lintPrefs.mutedRules.length)) history.lintPrefs = lintPrefs;
            writeWorldInfoHistory(bookPath, history, lease);
        } else if (action !== 'get') {
            if (revision !== worldInfoRevision(data) || headCommitId !== history.headCommitId) return response.sendStatus(409);
            if (action === 'commit') {
                if (typeof message !== 'string' || !message.trim() || message.length > 2000) return response.sendStatus(400);
                history = appendWorldInfoCommit(history, data, message.trim());
                writeWorldInfoHistory(bookPath, history, lease);
            } else {
                const commit = history.commits.find(item => item.id === commitId);
                if (!commit) return response.sendStatus(404);
                // Preserve uncommitted edits as well as the old HEAD before a rollback.
                history = appendWorldInfoCommit(history, data, 'Uncommitted changes');
                data = structuredClone(commit.snapshot);
                history = appendWorldInfoCommit(history, data, `Revert to ${commit.id.slice(0, 7)}: ${commit.message}`);
                writeWorldInfoWithHistory(bookPath, JSON.stringify(data, null, 4), history, lease);
            }
        }
        if (request.body.summary === true && action === 'get') {
            history = { ...history, commits: history.commits.filter(commit => commit.id === history.headCommitId) };
        }
        return response.send({ history, revision: worldInfoRevision(data), ...(action === 'restore' || request.body.includeBook === true ? { data } : {}) });
    } catch (error) {
        console.error('World Info history failed:', error);
        return response.sendStatus(error.status || 500);
    }
}));

router.post('/list', authoringRoute((request, response, lease) => {
    try {
        const data = [];
        readAuthoringFileLocked(lease, path.join(request.user.directories.worlds, '.directory-check'));
        const jsonFiles = fs.readdirSync(request.user.directories.worlds, { withFileTypes: true })
            .filter((file) => file.isFile() && path.extname(file.name).toLowerCase() === '.json')
            .sort((a, b) => a.name.localeCompare(b.name));

        for (const file of jsonFiles) {
            try {
                const filePath = path.join(request.user.directories.worlds, file.name);
                const fileContents = readAuthoringFileLocked(lease, filePath).bytes.toString('utf8');
                const fileContentsParsed = tryParse(fileContents) || {};
                const fileExtensions = fileContentsParsed?.extensions || {};
                const fileNameWithoutExt = path.parse(file.name).name;
                const fileData = {
                    file_id: fileNameWithoutExt,
                    name: fileContentsParsed?.name || fileNameWithoutExt,
                    extensions: _.isObjectLike(fileExtensions) ? fileExtensions : {},
                };
                data.push(fileData);
            } catch (err) {
                console.warn(`Error reading or parsing World Info file ${file.name}:`, err);
            }
        }

        return response.send(data);
    } catch (err) {
        console.error('Error reading World Info directory:', err);
        return response.sendStatus(500);
    }
}));

router.post('/get', authoringRoute((request, response) => {
    if (!request.body?.name) {
        return response.sendStatus(400);
    }

    const file = readWorldInfoFile(request.user.directories, request.body.name, false);

    if (!file) {
        return response.sendStatus(404);
    }

    // Clients echo this revision on conditional saves so a stale copy cannot overwrite another client's edit.
    response.set('X-World-Info-Revision', worldInfoRevision(file));
    return response.send(file);
}));

router.post('/delete', authoringRoute((request, response, lease) => {
    if (!request.body?.name) {
        return response.sendStatus(400);
    }

    const worldInfoName = request.body.name;
    const filename = getExistingWorldInfoFilename(request.user.directories, worldInfoName);
    if (!filename) {
        return response.sendStatus(404);
    }
    const pathToWorldInfo = path.join(request.user.directories.worlds, filename);

    assertNativeMediaTargetIdle(lease, { kind: 'lorebook', id: filename });
    const { directories } = request.user;
    const name = path.parse(filename).name;
    let notebooks;
    const remove = () => {
        // Notebook links go first, so a book that cannot be deleted keeps them.
        notebooks = relinkNotebookLorebooksLocked(lease, { fromFilename: filename });
        try {
            deleteAuthoringFileLocked(lease, pathToWorldInfo);
        } catch (error) {
            notebooks.undo();
            throw error;
        }
        deleteWorldInfoHistory(pathToWorldInfo, lease);
    };
    let litterbox;
    try {
        if (disposalOf(request) === 'litterbox') {
            const history = worldInfoHistoryPath(pathToWorldInfo);
            litterbox = moveToLitterboxLocked(lease, {
                directories, kind: 'lorebook', label: name, origin: { name }, batch: request.body.batch, kinds: LITTERBOX_KIND_HOOKS, timeMachine: { kind: 'lorebook', target: name },
                files: [{ filename: pathToWorldInfo, role: 'record' }, ...fs.existsSync(history) ? [{ filename: history, role: 'history' }] : []],
                remove: item => {
                    remove();
                    item.manifest.linked.notebooks = notebooks.report;
                },
            });
            noteLorebookDeletedForStoriesLocked(lease, directories, name, litterbox.id);
        }
    } catch (error) {
        if (sendLitterboxError(response, error)) return response;
        throw error;
    }
    if (!litterbox) {
        remove();
        if (request.body.disposal !== 'internal') noteDeletedForGoodLocked(lease, { kind: 'lorebook', target: name });
        removeSourceMemory(directories, { world: name });
    }
    announceNotebookChanges(request, notebooks.report);

    return response.send({ ok: true, notebooks: notebooks.report, ...litterbox && { litterbox } });
}));

router.post('/import', authoringRoute((request, response, lease) => {
    if (!request.file) return response.sendStatus(400);

    const pathToUpload = path.join(request.file.destination, request.file.filename);

    try {
        const requestedName = request.body.name ?? path.parse(request.file.originalname).name;
        const filename = getExistingWorldInfoFilename(request.user.directories, requestedName)
            ?? getWorldInfoFilename(requestedName);
        if (!filename) {
            return response.status(400).send('The world info file needs a name.');
        }

        assertNativeMediaTargetIdle(lease, { kind: 'lorebook', id: filename });

        let fileContents = request.body.convertedData ?? fs.readFileSync(pathToUpload);
        try {
            fileContents = typeof fileContents === 'string'
                ? fileContents.replace(/^\uFEFF/, '')
                : new TextDecoder('utf-8', { fatal: true }).decode(fileContents);
        } catch {
            return response.status(400).send('That file is not a valid world info file.');
        }
        const worldContent = tryParse(fileContents);
        if (!isValidWorldInfoData(worldContent)) {
            console.warn(`World Info import rejected: '${requestedName}' is not a valid world info file`);
            return response.status(400).send('That file is not a valid world info file.');
        }
        // Books shared before the rename keep Pathfinder and World Info Lab data under the old keys.
        if (migrateLegacyWorldNames(worldContent)) fileContents = JSON.stringify(worldContent, null, 4);

        const pathToNewFile = path.join(request.user.directories.worlds, filename);
        if (request.body.revision !== undefined) {
            const expectedRevision = request.body.revision === '' ? null : request.body.revision;
            const currentFile = readAuthoringFileLocked(lease, pathToNewFile);
            const currentRevision = currentFile ? worldInfoRevision(parseSavedWorldInfo(currentFile.bytes.toString('utf8'))) : null;
            if (currentRevision !== expectedRevision) return response.sendStatus(409);
        }
        if (request.body.history !== undefined) {
            const importedHistory = tryParse(request.body.history);
            if (!validateWorldInfoHistory(importedHistory)) return response.sendStatus(400);
            const current = readAuthoringFileLocked(lease, pathToNewFile);
            const currentBook = current ? parseSavedWorldInfo(current.bytes.toString('utf8')) : null;
            const history = mergeWorldInfoHistory(readWorldInfoHistory(pathToNewFile, lease), importedHistory, currentBook);
            writeWorldInfoWithHistory(pathToNewFile, fileContents, history, lease);
        } else {
            writeWorldInfoFile(pathToNewFile, fileContents, lease);
        }
        return response.send({ name: path.parse(pathToNewFile).name, revision: worldInfoRevision(worldContent) });
    } catch (err) {
        console.error('World Info import failed:', err);
        return response.sendStatus(err.status || 500);
    } finally {
        fs.rmSync(pathToUpload, { force: true });
    }
}));

router.post('/edit', authoringRoute((request, response, lease) => {
    if (!request.body) {
        return response.sendStatus(400);
    }

    if (!request.body.name) {
        return response.status(400).send('The world info file needs a name.');
    }

    try {
        if (!isValidWorldInfoData(request.body.data)) {
            throw new Error('World info must contain an entries list');
        }
    } catch (err) {
        return response.status(400).send('That file is not a valid world info file.');
    }

    const filename = getExistingWorldInfoFilename(request.user.directories, request.body.name)
        ?? getWorldInfoFilename(request.body.name);
    const pathToFile = path.join(request.user.directories.worlds, filename);
    const worldName = path.parse(filename).name;

    if (!worldName) {
        return response.status(400).send('The world info file needs a name.');
    }

    assertNativeMediaTargetIdle(lease, { kind: 'lorebook', id: filename });

    if (request.body.revision !== undefined) {
        const currentFile = readAuthoringFileLocked(lease, pathToFile);
        const currentRevision = currentFile ? worldInfoRevision(parseSavedWorldInfo(currentFile.bytes.toString('utf8'))) : null;
        if (currentRevision !== request.body.revision) return response.sendStatus(409);
    }

    writeWorldInfoFile(pathToFile, JSON.stringify(request.body.data, null, 4), lease);

    return response.send({ ok: true, name: worldName, revision: worldInfoRevision(request.body.data) });
}));

router.post('/rename', authoringRoute((request, response, lease) => {
    const { oldName, newName, data } = request.body ?? {};
    if (!oldName || !newName || !isValidWorldInfoData(data)) {
        return response.sendStatus(400);
    }

    const oldFilename = getExistingWorldInfoFilename(request.user.directories, oldName);
    const newFilename = getWorldInfoFilename(newName);
    const canonicalName = getWorldInfoName(newName);
    if (!oldFilename || !newFilename || getWorldInfoName(oldName) === canonicalName) {
        return response.status(400).send('The new name must be different from the current one.');
    }

    const oldPath = path.join(request.user.directories.worlds, oldFilename);
    const newPath = path.join(request.user.directories.worlds, newFilename);
    assertNativeMediaTargetIdle(lease, { kind: 'lorebook', id: oldFilename });
    assertNativeMediaTargetIdle(lease, { kind: 'lorebook', id: newFilename });
    if (request.body.revision !== undefined) {
        const current = readAuthoringFileLocked(lease, oldPath);
        if (!current || worldInfoRevision(parseSavedWorldInfo(current.bytes.toString('utf8'))) !== request.body.revision) return response.sendStatus(409);
    }
    const existingTargetFilename = getExistingWorldInfoFilename(request.user.directories, newName);
    if (existingTargetFilename || fs.existsSync(newPath)) {
        return response.sendStatus(409);
    }

    try {
        readAuthoringFileLocked(lease, newPath);
        writeWorldInfoFile(oldPath, JSON.stringify(data, null, 4), lease);
        fs.renameSync(oldPath, newPath);
        fsyncDirectorySync(path.dirname(oldPath));
        let undoMemory;
        let notebooks;
        let undoStories;
        try {
            undoMemory = renameWorldMemory(request.user.directories, getWorldInfoName(oldName), canonicalName);
            notebooks = relinkNotebookLorebooksLocked(lease, { fromFilename: oldFilename, toFilename: newFilename });
            renameWorldInfoHistory(oldPath, newPath, lease);
            undoStories = relinkLitterboxStoriesLocked(lease, request.user.directories, getWorldInfoName(oldName), canonicalName);
        } catch (error) {
            undoStories?.();
            notebooks?.undo();
            undoMemory?.();
            fs.renameSync(newPath, oldPath);
            fsyncDirectorySync(path.dirname(oldPath));
            throw error;
        }
        announceNotebookChanges(request, notebooks.report);
        return response.send({ ok: true, name: canonicalName, revision: worldInfoRevision(data), notebooks: notebooks.report });
    } catch (err) {
        console.error('World Info rename failed:', err);
        return response.sendStatus(err.status || 500);
    }
}));

// The API key for a natural activation decision preset. Without `key` it only reports whether one is saved.
router.post('/natural-key', (request, response) => {
    const { preset, key } = request.body ?? {};
    const value = typeof key === 'string' ? key.trim() : key;
    if (value !== undefined && (typeof value !== 'string' || value.length > 4096 || /[^\x21-\x7e]/.test(value))) {
        return response.status(400).json({ error: 'The API key is invalid.' });
    }
    const status = updateNaturalDecisionKey(request.user.directories, preset, value);
    if (!status) return response.status(400).json({ error: 'The decision preset is unknown.' });
    return response.json(status);
});

// 'Let AI choose' for natural activation: one bounded model call for a reply the browser is
// preparing. Nothing is retried; when the browser must use its own connection (a connection
// the server cannot call) the answer says so instead of calling anything.
router.post('/natural-select', async (request, response) => {
    const { settings, request: chooserRequest } = request.body ?? {};
    if (!isValidNaturalChooserRequest(chooserRequest)) {
        return response.status(400).json({ error: 'The natural activation request is invalid.' });
    }
    const controller = new AbortController();
    const abort = () => { if (!response.writableEnded) controller.abort(); };
    response.on('close', abort);
    try {
        let model;
        try {
            model = resolveNaturalModel(request.user.directories, settings);
        } catch (error) {
            return response.json({ ok: false, reason: 'unavailable', message: String(error?.message ?? '') });
        }
        if (model.useExistingConnection || model.protocol === 'legacy' && model.backend === 'horde') return response.json({ useExistingConnection: true });
        const outcome = await requestNaturalChoice(request.user.directories, model, chooserRequest,
            { signal: controller.signal, owner: request.user.profile?.handle });
        if (!controller.signal.aborted) response.json(outcome);
    } finally {
        response.off('close', abort);
    }
});
