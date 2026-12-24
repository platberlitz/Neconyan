import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { normalizeConversationGroupRecord } from '../endpoints/conversation-groups.js';
import { normalizeConversationSettings } from '../endpoints/conversation-generation.js';
import { getConversationThreadKey, readConversationStoreForWrite, readUserSettingsWithStatus, saveConversationStore } from '../endpoints/conversation-store.js';
import { getConversationPersonaId, MAX_ARRAY_LENGTH, scopeConversationStorageKey, unScopeConversationStorageKey, validateStoreStructure } from '../endpoints/conversation-utils.js';
import { restartConversationAutomation } from '../generation/conversation-auto-policy.js';
import { roleplayError, withRoleplayAccount } from '../roleplay-store.js';
import { getSettingsVersion } from '../settings-version.js';
import { assertOwner } from './chat-kind.js';
import { diskFull } from './disposal.js';
import { characterName, ownValue } from './entity-files.js';
import { groupFile } from './group-list.js';
import { settleStagedLocked } from './recovery.js';
import {
    commitItemLocked, createItem, discardItem, freeSpaceFor, itemInProgress, itemReceipt, markStaged, noRoom, payloadIntact, payloadPath, releaseItem, writeIntoItemSync,
} from './store.js';
import { formatLocaleSlots } from '../../public/scripts/localization-format.js';
import { uiText } from '../../public/scripts/ui-text.js';

const THREADS_FILE = 'conversation/threads.json';

const branchesOf = record => Object.values(record?.branches ?? {});
const messagesOf = branch => Array.isArray(branch?.messages) ? branch.messages : [];
const requestFor = directories => ({ user: { directories, profile: { handle: path.basename(directories.root) } } });
const normalizeGroupRecord = group => normalizeConversationGroupRecord(group, normalizeConversationSettings);
const readThreads = item => JSON.parse(fs.readFileSync(payloadPath(item, THREADS_FILE), 'utf8'));

function groupName(directories, groupId, record) {
    let name = record?.name;
    if (!name) {
        try { name = JSON.parse(fs.readFileSync(groupFile(directories, groupId), 'utf8')).name; } catch { /* A Conversation group has no file of its own. */ }
    }
    return typeof name === 'string' && name.trim() ? name.trim() : 'Group';
}

/** The threads live inside the settings file, so the copy holds the removed records rather than a file. */
function stageThreads(directories, { avatar, groupId, personaId, removed, batch }) {
    const label = groupId ? groupName(directories, groupId, removed.group) : characterName(directories, avatar);
    const records = Object.values(removed.characters);
    const branches = records.flatMap(branchesOf);
    const data = JSON.stringify({ schema: 1, avatar, groupId, personaId, ...removed });
    if (!freeSpaceFor(directories, Buffer.byteLength(data))) throw noRoom(label);
    let item = null;
    try {
        item = createItem(directories, {
            kind: groupId ? 'conversation-group' : 'conversation-dm', label, batch,
            origin: { group: Boolean(groupId), avatar: avatar || null, groupId: groupId || null, personaId, ownGroup: Boolean(removed.group), keys: Object.keys(removed.characters) },
        });
        writeIntoItemSync(item, THREADS_FILE, 'record', data);
        markStaged(item, {
            counts: {
                messages: branches.reduce((total, branch) => total + messagesOf(branch).length, 0),
                branches: branches.length,
                ...(groupId ? { members: removed.group?.members?.length ?? 0 } : {}),
            },
        });
        return item;
    } catch (error) {
        if (item) discardItem(directories, item.id);
        throw diskFull(error) ? noRoom(label) : error;
    }
}

/**
 * Keeps a copy of the threads a delete removes, then lets it save. `save` writes the settings file before it first waits, so the copy
 * and the delete share one account lock and the store cannot change between them.
 * @param {{base: any, threads: any, save: () => Promise<any>}} options
 * @returns {Promise<{saved: any, litterbox?: any}>}
 */
export async function moveConversationThreads({ base, threads, save }) {
    const { directories } = base;
    let item = null;
    let pending = null;
    try {
        withRoleplayAccount(base, null, () => {
            item = stageThreads(directories, threads);
            pending = save();
            pending.catch(() => {});
        });
        const saved = await pending;
        if (!saved.ok) {
            discardItem(directories, item.id);
            return { saved };
        }
        const litterbox = itemReceipt(item);
        try {
            withRoleplayAccount(base, null, lease => commitItemLocked(lease, item));
        } catch (error) {
            console.error('Litterbox: a deleted Conversation thread will be settled later.', error);
        }
        return { saved, litterbox };
    } catch (error) {
        if (item && pending) {
            await pending.catch(() => {});
            try {
                withRoleplayAccount(base, null, lease => settleStagedLocked(lease, item, conversationKind));
            } catch (settleError) {
                console.error('Litterbox: a delete that failed will be settled later.', settleError);
            }
        }
        throw error;
    } finally {
        if (item && itemInProgress(item.id)) releaseItem(item);
    }
}

/** The store as it is now. A settings file nobody can read must stop the work, never look like deleted threads. */
function readLiveStore(directories) {
    const request = requestFor(directories);
    const settings = readUserSettingsWithStatus(request);
    const version = settings.ok ? getSettingsVersion(settings.data) : null;
    const context = settings.ok ? readConversationStoreForWrite(request, version, normalizeGroupRecord) : settings;
    if (!context.ok) throw roleplayError('LITTERBOX_CONVERSATION_UNREADABLE', uiText('Conversation could not be read, so nothing was changed. Try again.'), 500);
    return { request, version, store: context.store, snapshot: context.snapshot };
}

function sameBranch(live, kept) {
    if (!live) return false;
    if (live.lifetimeSeed) return live.lifetimeSeed === kept.lifetimeSeed;
    // An older branch has no seed on disk; the empty one a delete leaves behind always has.
    const [liveMessages, keptMessages] = [messagesOf(live), messagesOf(kept)];
    return liveMessages.length >= keptMessages.length && liveMessages[0]?.mes === keptMessages[0]?.mes;
}

const sameGroup = (group, kept) => String(group?.id) === kept.groupId && getConversationPersonaId(group?.personaId) === kept.personaId;

/** The delete is one write, so either everything it took is still there or all of it is gone. */
function threadsState(lease, item) {
    const kept = readThreads(item);
    const { store } = readLiveStore(item.directories);
    const reminders = new Set(store.reminders.map(reminder => reminder?.id));
    const present = Object.entries(kept.characters).every(([key, record]) => {
        const live = ownValue(store.characters, key);
        return live && Object.entries(record.branches ?? {}).every(([id, branch]) => sameBranch(ownValue(live.branches, id), branch));
    });
    return present && kept.reminders.every(reminder => reminders.has(reminder.id)) && (!kept.group || store.groups.some(group => sameGroup(group, kept)))
        ? 'all-present-and-equal' : 'main-gone';
}

/** Where a kept record goes: its own key, or for a group whichever member key holds the group's thread now. */
function liveKeyFor(store, kept, key) {
    if (!kept.groupId) return key;
    const prefix = `group:${kept.groupId}:`;
    return Object.keys(store.characters).find(name => unScopeConversationStorageKey(name, kept.personaId)?.startsWith(prefix)) ?? key;
}

const isBlank = record => !record.memorySummary && branchesOf(record).every(branch => !branch?.memorySummary && !messagesOf(branch).length);

const liveBranches = store => Object.values(store.characters).flatMap(branchesOf);

/** A restored branch keeps the seed it was deleted with, so links to it work again and a restore cut short knows its own work. */
function isRestored(store, kept) {
    const live = new Set(liveBranches(store).map(branch => branch?.lifetimeSeed));
    const branches = Object.values(kept.characters).flatMap(branchesOf);
    return branches.length > 0 && branches.every(({ lifetimeSeed }) => live.has(lifetimeSeed));
}

function putThreadsBack(store, kept, newIds, now) {
    const restored = [];
    const moved = new Map();
    const keys = Object.keys(kept.characters);
    const targets = new Map(keys.map(key => [key, liveKeyFor(store, kept, key)]));
    for (const key of keys) {
        const record = kept.characters[key];
        const target = targets.get(key);
        const live = ownValue(store.characters, target);
        if (!live || isBlank(live)) {
            // A Character Schedule made or kept since the delete is newer than the copy.
            store.characters[target] = live?.schedule ? { ...record, schedule: live.schedule } : record;
            restored.push(...branchesOf(record).map(branch => ({ key: target, branch })));
        } else {
            live.branches ??= {};
            for (const [id, branch] of Object.entries(record.branches ?? {})) {
                const added = { ...branch, id: newIds[key][id], name: `${branch.name || 'Conversation'} (restored)` };
                live.branches[added.id] = added;
                moved.set(id, added.id);
                restored.push({ key: target, branch: added });
            }
        }
        const persona = ownValue(kept.legacyAssignments, key);
        if (persona && target === key && !ownValue(store.legacyThreadPersonaAssignments, key)) store.legacyThreadPersonaAssignments[key] = persona;
    }
    if (kept.group && !store.groups.some(group => sameGroup(group, kept))) store.groups.push(kept.group);
    const known = new Set(store.reminders.map(reminder => reminder?.id));
    for (const reminder of kept.reminders) {
        const pending = !reminder.fired && !reminder.invalidAt;
        if (known.has(reminder.id) || (pending && !(Number(reminder.triggerAt) > now))) continue;
        store.reminders.push(moved.has(reminder.branchId) ? { ...reminder, branchId: moved.get(reminder.branchId) } : reminder);
    }
    for (const { key, branch } of restored) {
        restartConversationAutomation(branch, {
            settings: normalizeConversationSettings(store.characters[key].settings),
            target: { avatar: kept.avatar || key.split(':').at(-1), groupId: kept.groupId, personaId: kept.personaId, branchId: branch.id },
            timeZone: store.automation?.timeZone || 'UTC', now,
        });
    }
}

function restoreThreads(item) {
    const kept = readThreads(item);
    const { request, version, store, snapshot } = readLiveStore(item.directories);
    const { newIds } = item.manifest.restore;
    let saved = store;
    if (!isRestored(store, kept)) {
        putThreadsBack(store, kept, newIds, Date.now());
        const { label } = item.manifest;
        if (store.groups.length > MAX_ARRAY_LENGTH || store.reminders.length > MAX_ARRAY_LENGTH || !validateStoreStructure(store, { strictMessages: false }).valid) {
            throw roleplayError('LITTERBOX_CONVERSATION_FULL', formatLocaleSlots(uiText('Conversation has no room for ${0}. Delete some threads, groups or reminders, then try again.'), label), 409);
        }
        saveConversationStore(request, store, version, { trustedConversationEffects: true, settingsSnapshot: snapshot })
            .catch(error => console.error('Litterbox: Conversation could not be saved.', error));
        // The save writes before it first waits, so the file already shows whether it worked.
        const after = readLiveStore(item.directories);
        if (after.version === version) throw roleplayError('LITTERBOX_CONVERSATION_CHANGED', uiText('Conversation changed while restoring. Try again.'), 409);
        saved = after.store;
    }
    const live = new Set(saved.reminders.map(reminder => reminder?.id));
    const dropped = kept.reminders.filter(reminder => !live.has(reminder.id)).length;
    const added = new Set(Object.values(newIds).flatMap(Object.values));
    const merged = liveBranches(saved).some(branch => added.has(branch?.id));
    return {
        report: [
            ...(merged ? [{ code: 'conversation-merged' }] : []),
            ...(dropped ? [{ code: 'reminders-dropped', count: dropped }] : []),
        ],
    };
}

/** What the page needs to show the restored threads without loading everything again. */
async function completeRestore(directories, answer) {
    const { avatar, groupId, personaId, keys } = answer.origin;
    const keyPrefix = groupId ? scopeConversationStorageKey(`group:${groupId}:`, personaId) : '';
    const soloKey = groupId ? [] : [getConversationThreadKey(avatar, '', personaId)];
    answer.conversation = { scope: { avatar: avatar ?? '', groupId: groupId ?? '', personaId, keyPrefix, keys: [...new Set([...soloKey, ...keys])] } };
}

export const conversationKind = Object.freeze({
    originalsState: threadsState,
    planRestoreLocked(lease, item) {
        if (!item.manifest.origin.ownGroup) assertOwner(item);
        const file = item.manifest.files.find(({ path: relative }) => relative === THREADS_FILE);
        if (!file || !payloadIntact(item, file)) {
            throw roleplayError('LITTERBOX_PAYLOAD_DAMAGED', `The kept copy of ${item.manifest.label} is damaged, so it cannot be restored.`, 409);
        }
        // For a thread started since the delete: the kept branches join it under names of their own.
        const newIds = Object.fromEntries(Object.entries(readThreads(item).characters).map(([key, record]) => [
            key, Object.fromEntries(Object.keys(record.branches ?? {}).map(id => [id, randomUUID()])),
        ]));
        return { steps: [{ role: 'record', files: [THREADS_FILE] }], name: item.manifest.label, renamedFrom: null, report: [], newIds };
    },
    runRestoreStepLocked: (lease, item) => restoreThreads(item),
    completeRestore,
});
