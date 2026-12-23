import fs from 'node:fs';
import path from 'node:path';
import sanitize from 'sanitize-filename';
import { read as readCard } from '../character-card-parser.js';
import { createEntityDateAdded, ensureEntityDateAdded } from '../entity-date-added.js';
import { commitRoleplayLifecycleLocked } from '../roleplay-lifecycle.js';
import { roleplayAvatarOwner, roleplayLease, roleplayPathKey } from '../roleplay-store.js';
import { sharedScratchpadFiles } from '../scratchpad/shared-sessions.js';
import { CONTENT_REFUSALS, filesOf, keepTime, placeFile, plainFile, writeNew } from './chat-files.js';
import { fileMatches, originalPath, payloadPath } from './store.js';

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export const ownValue = (record, key) => isRecord(record) && Object.hasOwn(record, key) ? record[key] : undefined;

/** One file as an entry for the copy, or nothing when it is not there. */
export function fileEntry(filename, role) {
    const stat = plainFile(filename);
    return stat ? [{ filename, role, extra: { modified: stat.mtimeMs } }] : [];
}

export function accountSettings(directories) {
    try { return JSON.parse(fs.readFileSync(path.join(directories.root, 'settings.json'), 'utf8')); } catch (error) {
        if (error?.code !== 'ENOENT') console.warn('Litterbox: the settings could not be read, so tags and similar links are not kept.', error);
        return {};
    }
}

export function characterName(directories, avatar) {
    try {
        const card = JSON.parse(readCard(fs.readFileSync(path.join(directories.characters, avatar))));
        const name = card?.data?.name || card?.name;
        if (typeof name === 'string' && name.trim()) return name.trim();
    } catch { /* A card nobody can read still has its file name. */ }
    return roleplayAvatarOwner(avatar);
}

export function dateAddedOf(directories, entity, id, filename) {
    const stat = plainFile(filename);
    const fallback = [stat?.ctimeMs, stat?.birthtimeMs, stat?.mtimeMs].find(time => Number.isFinite(time) && time > 0) ?? Date.now();
    // The store takes whole milliseconds only, and a file's own time has fractions.
    return Math.trunc(ensureEntityDateAdded(directories.root, entity, id, Math.trunc(fallback)));
}

/** Makes a character card or group file again in the slot its delete left behind. */
export function restoreEntityLocked(lease, item, { file, kind, locator, entity, id }) {
    const live = originalPath(item, file.path);
    if (fileMatches(live, file)) return;
    const { dateAdded } = item.manifest.origin;
    const bytes = fs.readFileSync(payloadPath(item, file.path));
    // The account journal refuses date entries for names such as 'Alice | Test.png', which card files may have.
    const journalled = id === sanitize(id);
    if (!journalled) createEntityDateAdded(item.directories.root, entity, id, dateAdded);
    try {
        commitRoleplayLifecycleLocked(lease, {
            action: 'litterbox-restore', intent: locator,
            steps: [{ op: 'create', kind, locator, bytes }],
            auxiliary: journalled ? [{ task: 'date-added-create', entity, id, time: dateAdded }] : [],
        });
    } catch (error) {
        const known = roleplayLease(lease).state.paths[roleplayPathKey(roleplayLease(lease).state, kind, locator)];
        if (!CONTENT_REFUSALS.has(error?.code) || error.roleplayWritePending || known || fs.lstatSync(live, { throwIfNoEntry: false })) throw error;
        // A file the store cannot read was deleted as a plain file, and goes back as one.
        createEntityDateAdded(item.directories.root, entity, id, dateAdded);
        writeNew(item.directories.root, live, bytes);
    }
    keepTime(live, file.modified);
}

/** Puts back the Scratchpad files a character or group shares between its chats, unless newer ones are in use. */
export function restoreScratchpad(item, step, scope) {
    const newer = { code: 'scratchpad-newer', name: item.manifest.label };
    const { sessions } = sharedScratchpadFiles(item.directories.root, scope);
    const copied = filesOf(item, 'scratchpad-sessions')[0];
    // The selection points into the sessions, so it only fits the ones it was kept with.
    if (step.role === 'scratchpad-selection' && plainFile(sessions) && !(copied && fileMatches(sessions, copied))) {
        return { kept: true, report: copied ? [] : [newer] };
    }
    return placeFile(item, step, originalPath(item, step.files[0]), newer);
}
