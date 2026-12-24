import fs from 'node:fs';
import path from 'node:path';
import { readAuthoringFileLocked, writeAuthoringFileLocked } from '../authoring-store.js';
import { clearDefaultPresetDeletion, findDefaultPreset } from '../endpoints/content-manager.js';
import { removeSourceMemory } from '../mewmory/store.js';
import { roleplayError } from '../roleplay-store.js';
import { deleteWorldInfoHistory, worldInfoHistoryPath } from '../world-info-history.js';
import { freeRestoreName } from './names.js';
import { fileMatches, originalPath, payloadIntact, payloadPath, readAllItems, saveRestorePlanLocked } from './store.js';
import { onLorebookRestoredLocked } from './story-kind.js';
import { formatLocaleSlots } from '../../public/scripts/localization-format.js';
import { uiText } from '../../public/scripts/ui-text.js';

const EXTENSION = '.json';

const recordOf = item => item.manifest.files.find(file => file.role === 'record');
const fileOf = (item, step) => item.manifest.files.find(file => file.path === step.path);
const folderOf = item => path.dirname(originalPath(item, recordOf(item).path));
const nameOf = item => path.basename(recordOf(item).path, EXTENSION);

/** Preset templates also carry their name inside the file, and the list shows that one. */
function recordBytes(item, name) {
    const bytes = fs.readFileSync(payloadPath(item, recordOf(item).path));
    const oldName = nameOf(item);
    if (item.manifest.kind !== 'preset' || name === oldName) return bytes;
    let value;
    try { value = JSON.parse(bytes.toString('utf8')); } catch { return bytes; }
    if (value?.name !== oldName) return bytes;
    return Buffer.from(JSON.stringify({ ...value, name }, null, 4));
}

/** @returns {boolean} false when another file already holds the place */
function writeOnce(lease, target, bytes) {
    const current = readAuthoringFileLocked(lease, target);
    if (current) return current.bytes.equals(bytes);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    writeAuthoringFileLocked(lease, target, bytes, { expected: null });
    return true;
}

function planRestoreLocked(lease, item) {
    if (!payloadIntact(item, recordOf(item))) {
        throw roleplayError('LITTERBOX_PAYLOAD_DAMAGED', formatLocaleSlots(uiText('The kept copy of ${0} is damaged and cannot be restored.'), item.manifest.label), 409);
    }
    const oldName = nameOf(item);
    const name = freeRestoreName(folderOf(item), oldName);
    const report = [];
    const links = item.manifest.linked.notebooks?.links;
    if (links) report.push({ code: 'notebook-links', count: links });
    return {
        name, renamedFrom: name === oldName ? null : oldName, report,
        steps: item.manifest.files.map(({ role, path: file }) => ({ role, path: file })).sort((a, b) => Number(b.role === 'record') - Number(a.role === 'record')),
    };
}

function runRestoreStepLocked(lease, item, step) {
    const { restore } = item.manifest;
    const folder = folderOf(item);
    if (step.role === 'record') {
        // Taken since the plan was made: move on to the next free name rather than write over anything.
        while (!writeOnce(lease, path.join(folder, restore.name + EXTENSION), recordBytes(item, restore.name))) {
            restore.name = freeRestoreName(folder, nameOf(item));
            restore.renamedFrom = restore.name === nameOf(item) ? null : nameOf(item);
            saveRestorePlanLocked(lease, item);
        }
        if (item.manifest.kind === 'preset') {
            const defaultPreset = findDefaultPreset(item.directories, { folder, name: restore.name });
            if (defaultPreset) clearDefaultPresetDeletion(item.directories, defaultPreset);
        }
        if (item.manifest.kind === 'lorebook') {
            onLorebookRestoredLocked(lease, item.directories, item, {
                oldName: nameOf(item),
                newName: restore.name,
                renamed: Boolean(restore.renamedFrom),
            });
        }
        return undefined;
    }
    const file = fileOf(item, step);
    if (!payloadIntact(item, file)) return { report: [{ code: 'file-damaged', role: step.role }] };
    const target = worldInfoHistoryPath(path.join(folder, restore.name + EXTENSION));
    if (!writeOnce(lease, target, fs.readFileSync(payloadPath(item, file.path)))) return { report: [{ code: 'file-newer', role: step.role }] };
    return undefined;
}

/** A book deleted by a server that then stopped still has its history file. */
function finishDeleteLocked(lease, item) {
    for (const file of item.manifest.files.filter(entry => entry.role === 'history')) {
        if (fileMatches(originalPath(item, file.path), file)) deleteWorldInfoHistory(originalPath(item, recordOf(item).path), lease);
    }
}

function putBackMissingLocked(lease, item) {
    for (const file of item.manifest.files) {
        if (payloadIntact(item, file)) writeOnce(lease, originalPath(item, file.path), fs.readFileSync(payloadPath(item, file.path)));
    }
}

const shared = { planRestoreLocked, runRestoreStepLocked, putBackMissingLocked };

export const lorebookKind = Object.freeze({
    ...shared,
    finishDeleteLocked,
    /** What chats remember from a book goes only when no book of that name is left, here or in the library. */
    purgeEffectsLocked(lease, item) {
        const { path: record } = recordOf(item);
        if (fs.existsSync(originalPath(item, record))) return;
        const { items } = readAllItems(item.directories);
        if (items.some(other => other.manifest.kind === 'lorebook' && recordOf(other)?.path === record)) return;
        removeSourceMemory(item.directories, { world: nameOf(item) });
    },
});

export const presetKind = Object.freeze({
    ...shared,
    /** The page keeps its presets in memory, so it gets the restored one with the answer. */
    async completeRestore(directories, answer) {
        const { folder } = answer.origin;
        if (typeof folder !== 'string') return;
        try { answer.preset = JSON.parse(await fs.promises.readFile(path.join(directories.root, folder, `${answer.name}${EXTENSION}`), 'utf8')); } catch (error) {
            console.warn('Litterbox: a restored preset shows after a reload.', error);
        }
    },
});
