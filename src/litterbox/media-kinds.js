import fs from 'node:fs';
import path from 'node:path';
import { readMetadataIndex, restoreMetadata } from '../endpoints/image-metadata.js';
import { roleplayError } from '../roleplay-store.js';
import { keepTime, writeNew } from './chat-files.js';
import { captureItem } from './disposal.js';
import { accountSettings, fileEntry, ownValue } from './entity-files.js';
import { freeRestoreName } from './names.js';
import { assertOriginalsUnchangedLocked, commitItemLocked, fileMatches, originalPath, payloadIntact, payloadPath, saveRestorePlanLocked } from './store.js';

const recordOf = item => item.manifest.files.find(file => file.role === 'record');
const folderOf = item => path.dirname(originalPath(item, recordOf(item).path));
const fileNameOf = item => path.basename(recordOf(item).path);

function freeFileName(item) {
    const { name, ext } = path.parse(fileNameOf(item));
    return freeRestoreName(folderOf(item), name, ext) + ext;
}

/** @returns {Promise<object|null>} null when there is no ordinary file to keep */
export async function capturePersona({ base, avatar, batch }) {
    const { directories } = base;
    const entries = fileEntry(path.join(directories.avatars, avatar), 'record');
    if (!entries.length) return null;
    const settings = accountSettings(directories).power_user;
    const name = ownValue(settings?.personas, avatar);
    const description = ownValue(settings?.persona_descriptions, avatar);
    const linked = name === undefined && description === undefined ? {} : {
        persona: { name: name ?? null, description: description ?? null, default: settings.default_persona === avatar },
    };
    return captureItem({
        directories, kind: 'persona', batch, entries, origin: { avatar },
        label: typeof name === 'string' && name ? name : path.parse(avatar).name,
        describe: () => ({ linked }),
    });
}

/** @returns {Promise<object|null>} null when there is no ordinary file to keep */
export async function captureBackground({ base, file, batch }) {
    const { directories } = base;
    const entries = fileEntry(path.join(directories.backgrounds, file), 'record');
    if (!entries.length) return null;
    const index = await readMetadataIndex(directories.root);
    const metadata = ownValue(index.images, `backgrounds/${file}`) ?? null;
    const folders = (Array.isArray(index.folders) ? index.folders : []).filter(folder => folder.thumbnailFile === file).map(folder => folder.id);
    return captureItem({
        directories, kind: 'background', batch, entries, origin: { file },
        label: path.parse(file).name,
        describe: () => ({ linked: metadata || folders.length ? { background: { metadata, folders } } : {} }),
    });
}

/** The last look before the image goes: from here on the kept copy counts. */
export function beginMediaDeleteLocked(lease, item) {
    assertOriginalsUnchangedLocked(lease, item);
    item.deleting = true;
}

export function finishMediaDeleteLocked(lease, item, linked = {}) {
    Object.assign(item.manifest.linked, linked);
    return commitItemLocked(lease, item);
}

function planRestoreLocked(lease, item) {
    const file = recordOf(item);
    if (!payloadIntact(item, file)) {
        throw roleplayError('LITTERBOX_PAYLOAD_DAMAGED', `The kept copy of ${item.manifest.label} is damaged and cannot be restored.`, 409);
    }
    const oldName = fileNameOf(item);
    const name = freeFileName(item);
    return {
        name, renamedFrom: name === oldName ? null : oldName,
        report: item.manifest.linked.conversationLinks ? [{ code: 'conversation-links' }] : [],
        steps: [{ role: 'record', path: file.path }],
    };
}

function runRestoreStepLocked(lease, item) {
    const { restore } = item.manifest;
    const file = recordOf(item);
    let target = path.join(folderOf(item), restore.name);
    // Taken since the plan was made: move on to the next free name rather than write over anything.
    while (fs.existsSync(target) && !fileMatches(target, file)) {
        restore.name = freeFileName(item);
        restore.renamedFrom = restore.name === fileNameOf(item) ? null : fileNameOf(item);
        saveRestorePlanLocked(lease, item);
        target = path.join(folderOf(item), restore.name);
    }
    if (!fs.existsSync(target)) writeNew(item.directories.root, target, fs.readFileSync(payloadPath(item, file.path)));
    keepTime(target, file.modified);
}

const shared = { planRestoreLocked, runRestoreStepLocked };

export const personaKind = Object.freeze({ ...shared });

export const backgroundKind = Object.freeze({
    ...shared,
    /** The image list is written asynchronously, so this part runs after the account lock is released. */
    async completeRestore(directories, { name, linked }) {
        if (!linked.background || !fs.existsSync(path.join(directories.backgrounds, name))) return;
        await restoreMetadata(directories.root, `backgrounds/${name}`, linked.background);
    },
});
