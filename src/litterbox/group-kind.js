import fs from 'node:fs';
import path from 'node:path';
import sanitize from 'sanitize-filename';
import { removeEntityDateAdded } from '../entity-date-added.js';
import { roleplayError, roleplayLease, withRoleplayAccount } from '../roleplay-store.js';
import { sharedScratchpadFiles } from '../scratchpad/shared-sessions.js';
import { assertNothingMissedLocked, chatEntries, filesOf, plainFile, planChatSteps, putBackMissing, removeCopiedExtras, restoredChatName, runChatStepLocked, savedStories } from './chat-files.js';
import { captureItem } from './disposal.js';
import { accountSettings, dateAddedOf, fileEntry, ownValue, restoreEntityLocked, restoreScratchpad } from './entity-files.js';
import { changeGroupLocked, groupFile, listedChats } from './group-list.js';
import { commitItemLocked, fileMatches, originalPath, payloadIntact } from './store.js';
import { formatLocaleSlots } from '../../public/scripts/localization-format.js';
import { uiText } from '../../public/scripts/ui-text.js';

const recordOf = item => filesOf(item, 'record')[0];
const locatorOf = chat => ({ group: true, chat, avatar: null });

/** A group file nobody can read lists no chats, as its delete has it. */
function readGroup(directories, groupId) {
    const text = fs.readFileSync(groupFile(directories, groupId), 'utf8');
    try { return JSON.parse(text) ?? {}; } catch { return {}; }
}

function groupEntries(directories, state, groupId) {
    const { sessions, selection } = sharedScratchpadFiles(directories.root, { kind: 'group', id: groupId });
    return [
        ...fileEntry(groupFile(directories, groupId), 'record'),
        ...fileEntry(sessions, 'scratchpad-sessions'),
        ...fileEntry(selection, 'scratchpad-selection'),
        ...chatEntries(directories, state, listedChats(readGroup(directories, groupId)).map(locatorOf)),
    ];
}

/** Copies a group with every chat it lists. Nothing is deleted yet. */
export async function captureGroup({ base, groupId, operationKey = null, batch }) {
    const { directories } = base;
    const entries = withRoleplayAccount(base, null, lease => groupEntries(directories, roleplayLease(lease).state, groupId));
    const filename = groupFile(directories, groupId);
    const { name } = readGroup(directories, groupId);
    const tags = ownValue(accountSettings(directories)?.tag_map, groupId);
    return captureItem({
        directories,
        kind: 'group',
        label: typeof name === 'string' && name.trim() ? name.trim() : groupId,
        batch,
        entries,
        origin: { groupId, dateAdded: dateAddedOf(directories, 'groups', path.basename(filename), filename), operationKey },
        describe: item => ({
            linked: tags === undefined ? {} : { tags },
            mewmory: savedStories(item),
            counts: { chats: filesOf(item, 'chat').length },
        }),
    });
}

export function beginGroupDeleteLocked(lease, item) {
    assertNothingMissedLocked(lease, item, groupEntries(item.directories, roleplayLease(lease).state, item.manifest.origin.groupId));
    item.deleting = true;
}

function finishDeleteLocked(lease, item) {
    removeCopiedExtras(item);
    removeEntityDateAdded(item.directories.root, 'groups', path.basename(recordOf(item).path));
}

export function finishGroupDeleteLocked(lease, item) {
    finishDeleteLocked(lease, item);
    return commitItemLocked(lease, item);
}

function planRestoreLocked(lease, item) {
    const { label } = item.manifest;
    const record = recordOf(item);
    const live = originalPath(item, record.path);
    if (fs.lstatSync(live, { throwIfNoEntry: false })) {
        // The same bytes mean an earlier restore got this far.
        if (!fileMatches(live, record)) throw roleplayError('LITTERBOX_NAME_TAKEN', formatLocaleSlots(uiText('${0} is already here as another group, so this one cannot be restored.'), label), 409);
    } else if (!payloadIntact(item, record)) {
        throw roleplayError('LITTERBOX_PAYLOAD_DAMAGED', `The kept copy of ${label} is damaged, so it cannot be restored.`, 409);
    }
    return {
        name: label,
        renamedFrom: null,
        steps: [
            { role: 'record', files: [record.path] },
            ...planChatSteps(lease, item),
            ...filesOf(item, 'scratchpad-sessions', 'scratchpad-selection').map(file => ({ role: file.role, files: [file.path] })),
            { role: 'group-list', files: [] },
        ],
    };
}

/** Chats that came back under another name are listed under that name. */
function relistChatsLocked(lease, item, step) {
    const renamed = new Map(filesOf(item, 'chat')
        .map(({ locator }) => [locator.chat, restoredChatName(item, locator)])
        .filter(([before, after]) => after && after !== before));
    if (!renamed.size) return;
    const current = chat => renamed.get(path.parse(sanitize(`${chat}.jsonl`)).name) ?? chat;
    changeGroupLocked(lease, step, item.manifest.origin.groupId, group => {
        const chats = group.chats.map(current);
        const active = current(group.chat_id);
        if (active === group.chat_id && chats.every((chat, index) => chat === group.chats[index])) return null;
        return { ...group, chats, chat_id: active };
    });
}

function runRestoreStepLocked(lease, item, step, context) {
    const { groupId } = item.manifest.origin;
    if (step.role === 'group-list') return relistChatsLocked(lease, item, step);
    if (step.role.startsWith('scratchpad-')) return restoreScratchpad(item, step, { kind: 'group', id: groupId });
    if (step.role !== 'record') return runChatStepLocked(lease, item, step, context);
    const file = recordOf(item);
    return restoreEntityLocked(lease, item, { file, kind: 'group', locator: { groupId }, entity: 'groups', id: path.basename(file.path) });
}

export const groupExists = (directories, groupId) => Boolean(plainFile(groupFile(directories, groupId)));

export const groupKind = Object.freeze({
    planRestoreLocked,
    runRestoreStepLocked,
    finishDeleteLocked,
    putBackMissingLocked: (lease, item) => putBackMissing(item),
});
