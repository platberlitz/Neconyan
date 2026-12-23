/**
 * Pure merge helpers for the Conversation store sync boundary. They compare the
 * last acknowledged server snapshot, the current browser state and a fresh
 * server read, and decide how to reconcile them without executing anything.
 */
import { MAX_THREAD_MESSAGES } from './constants.js';
import { isUnsafeObjectKey } from './object-keys.js';

export function isPlainConversationObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function cloneConversationValue(value) {
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

const PERSONA_THREAD_PREFIX = 'persona:';
const GROUP_THREAD_PREFIX = 'group:';

/** The group a thread key belongs to, '' for a solo key. Kept dependency-free so the merge stays pure. */
function groupIdFromThreadKey(key) {
    let value = String(key || '');
    if (value.startsWith(PERSONA_THREAD_PREFIX)) {
        const rest = value.slice(PERSONA_THREAD_PREFIX.length);
        const separator = rest.indexOf(':');
        if (separator < 0) return '';
        value = rest.slice(separator + 1);
    }
    if (!value.startsWith(GROUP_THREAD_PREFIX)) return '';
    const rest = value.slice(GROUP_THREAD_PREFIX.length);
    const separator = rest.indexOf(':');
    return separator < 0 ? '' : rest.slice(0, separator);
}

function canonicalConversationValue(value) {
    if (Array.isArray(value)) {
        return value.map(canonicalConversationValue);
    }
    if (value && typeof value === 'object') {
        return Object.keys(value).sort().reduce((result, key) => {
            result[key] = canonicalConversationValue(value[key]);
            return result;
        }, {});
    }
    return value;
}

export function conversationValuesEqual(left, right) {
    return JSON.stringify(canonicalConversationValue(left)) === JSON.stringify(canonicalConversationValue(right));
}

function copyBranch(branch) {
    return isPlainConversationObject(branch) ? cloneConversationValue(branch) : branch;
}

/** True when a branch or thread identity is intact: same createdAt, so its receipts apply. */
export function isSameConversationBranchIdentity(savedBranch, currentBranch) {
    return isPlainConversationObject(savedBranch)
        && isPlainConversationObject(currentBranch)
        && String(savedBranch.createdAt || '') === String(currentBranch.createdAt || '');
}

function messageId(message) {
    return String(message?.id || '');
}

/**
 * Merge one branch's message list. Server order is authoritative, but every
 * server message the browser has never seen (a native append) is inserted at
 * its server position; browser edits and deletions of known messages win, and
 * brand-new browser messages are appended after the server list.
 */
function mergeMessageLists(serverMessages, localMessages, savedMessages, limit = MAX_THREAD_MESSAGES) {
    const serverList = Array.isArray(serverMessages) ? serverMessages : [];
    const localList = Array.isArray(localMessages) ? localMessages : [];
    const savedList = Array.isArray(savedMessages) ? savedMessages : [];
    if (conversationValuesEqual(localList, savedList)) return cloneConversationValue(serverList);
    if (conversationValuesEqual(serverList, savedList)) return cloneConversationValue(localList);
    // Legacy messages have no stable identity. Match complete content by occurrence,
    // without manufacturing ids or timestamps during a read.
    const entries = list => {
        const counts = new Map();
        return list.map(message => {
            const id = messageId(message);
            if (id) return [`id:${id}`, message];
            const content = JSON.stringify(canonicalConversationValue(message));
            const occurrence = counts.get(content) || 0;
            counts.set(content, occurrence + 1);
            return [`legacy:${content}:${occurrence}`, message];
        });
    };
    const savedById = new Map(entries(savedList));
    const localById = new Map(entries(localList));
    const serverEntries = entries(serverList);
    const serverIds = new Set(serverEntries.map(([id]) => id));
    const legacyKeys = map => [...map.keys()].filter(key => key.startsWith('legacy:'));
    const savedLegacy = legacyKeys(savedById);
    const localLegacy = legacyKeys(localById);
    const serverLegacy = legacyKeys(new Map(serverEntries));
    const removed = keys => savedLegacy.some(key => !keys.includes(key));
    const added = keys => keys.some(key => !savedById.has(key));
    const ambiguousDeletion = savedLegacy.some(key => !key.endsWith(':0') && !localById.has(key) && !serverIds.has(key)
        && (localById.has(key.slice(0, key.lastIndexOf(':')) + ':0') || serverIds.has(key.slice(0, key.lastIndexOf(':')) + ':0')));
    if (ambiguousDeletion || (removed(localLegacy) && added(localLegacy)) || (removed(serverLegacy) && added(serverLegacy))
        || localLegacy.some(key => !savedById.has(key) && serverIds.has(key))
        || (removed(serverLegacy) && serverEntries.some(([key]) => key.startsWith('id:') && !savedById.has(key)))
        || (removed(localLegacy) && [...localById.keys()].some(key => key.startsWith('id:') && !savedById.has(key)))) return null;
    if (conversationValuesEqual(serverList, localList)) return cloneConversationValue(serverList);
    const merged = [];

    for (const [id, serverMessage] of serverEntries) {
        const local = localById.get(id);
        const saved = savedById.get(id);
        if (!local) {
            // Absent locally. If the browser had already acknowledged it and the
            // server has not touched it, the browser deleted it: honor that.
            // Otherwise it is an unseen native append (or the server also
            // changed it, where the server wins).
            if (saved && conversationValuesEqual(serverMessage, saved)) {
                continue;
            }
            merged.push(cloneConversationValue(serverMessage));
            continue;
        }
        if (!saved) {
            // The browser never saw a baseline for an id the server already
            // has, so a browser-side edit of it is stale: the server wins.
            merged.push(cloneConversationValue(serverMessage));
            continue;
        }
        // Local changes win; an untouched browser copy keeps the server value.
        merged.push(cloneConversationValue(conversationValuesEqual(local, saved) ? serverMessage : local));
    }

    for (const [id, message] of entries(localList)) {
        if (id && serverIds.has(id)) {
            continue;
        }
        // A message the browser had acknowledged but the server no longer has
        // was deleted there; keep it only when the browser edited it meanwhile.
        if (savedById.has(id) && (serverList.length >= limit || conversationValuesEqual(message, savedById.get(id)))) {
            continue;
        }
        merged.push(cloneConversationValue(message));
    }

    return merged.slice(-limit);
}

/**
 * Merge an object's plain fields with the same three-way rule as messages:
 * a field only the browser changed is kept, a field only the server changed
 * follows the server, and a field both changed follows the server. Nested
 * structures that need their own merge (branches, messages, protected records)
 * are excluded by the caller.
 */
function mergePlainFields(serverObject, localObject, savedObject, skip = new Set()) {
    const server = isPlainConversationObject(serverObject) ? serverObject : {};
    const local = isPlainConversationObject(localObject) ? localObject : {};
    const saved = isPlainConversationObject(savedObject) ? savedObject : {};
    const result = {};
    for (const key of new Set([...Object.keys(server), ...Object.keys(local)])) {
        if (skip.has(key) || isUnsafeObjectKey(key)) {
            continue;
        }
        const serverValue = Object.hasOwn(server, key) ? server[key] : undefined;
        const localValue = Object.hasOwn(local, key) ? local[key] : undefined;
        const savedValue = Object.hasOwn(saved, key) ? saved[key] : undefined;
        if (conversationValuesEqual(localValue, savedValue)) {
            if (Object.hasOwn(server, key)) {
                result[key] = cloneConversationValue(serverValue);
            }
        } else if (conversationValuesEqual(serverValue, savedValue)) {
            if (Object.hasOwn(local, key)) {
                result[key] = cloneConversationValue(localValue);
            }
        } else if (Object.hasOwn(server, key)) {
            // Both sides changed differently: the server wins shared metadata.
            result[key] = cloneConversationValue(serverValue);
        }
    }
    return result;
}

function mergeBranch(serverBranch, localBranch, savedBranch) {
    if (!isPlainConversationObject(serverBranch)) {
        return isPlainConversationObject(localBranch) ? copyBranch(localBranch) : serverBranch;
    }
    if (!isPlainConversationObject(localBranch)) {
        return copyBranch(serverBranch);
    }
    const merged = mergePlainFields(serverBranch, localBranch, savedBranch, new Set(['messages', 'serverOperations', 'automationClaims', 'pendingPresentations', 'readThrough', 'messageEditRevision', 'messageContentHash']));
    for (const key of ['pendingPresentations', 'readThrough', 'messageEditRevision', 'messageContentHash']) {
        if (serverBranch[key] !== undefined) merged[key] = serverBranch[key];
    }
    if (serverBranch.readThrough !== undefined) merged.unread = serverBranch.unread;
    merged.messages = mergeMessageLists(serverBranch.messages, localBranch.messages, savedBranch?.messages);
    if (!merged.messages) return null;
    if (isSameConversationBranchIdentity(savedBranch, localBranch)) {
        for (const key of ['serverOperations', 'automationClaims']) {
            if (isPlainConversationObject(localBranch[key])) {
                merged[key] = cloneConversationValue(localBranch[key]);
            }
        }
    }
    return merged;
}

function mergeBranchMap(serverBranches, localBranches, savedBranches) {
    const merged = {};
    const serverMap = isPlainConversationObject(serverBranches) ? serverBranches : {};
    const localMap = isPlainConversationObject(localBranches) ? localBranches : {};
    const savedMap = isPlainConversationObject(savedBranches) ? savedBranches : {};
    for (const id of Object.keys(serverMap)) {
        if (isUnsafeObjectKey(id)) {
            continue;
        }
        // A branch present on the server but not locally was removed in the
        // browser: honor the deletion only when the server copy is unchanged,
        // otherwise the server changed it too and the conflict is reported.
        if (!Object.hasOwn(localMap, id)) {
            if (Object.hasOwn(savedMap, id)) {
                if (conversationValuesEqual(serverMap[id], savedMap[id])) {
                    continue;
                }
                return { conflict: true };
            }
            merged[id] = copyBranch(serverMap[id]);
            continue;
        }
        if (!Object.hasOwn(savedMap, id)) {
            // Different new branches under one key cannot be combined safely.
            // Chat link IDs are assigned by the server, so a copied one is not content.
            const content = branch => Object.fromEntries(Object.entries(branch).filter(([key]) => !['messageEditRevision', 'messageContentHash', 'serverOperations', 'automationClaims', 'pendingPresentations', 'readThrough', 'navigationId'].includes(key)));
            if (!conversationValuesEqual(content(serverMap[id]), content(localMap[id]))) return { conflict: true };
            merged[id] = copyBranch(serverMap[id]);
            continue;
        }
        const localBranch = localMap[id];
        const savedBranch = savedMap[id];
        const localChanged = !conversationValuesEqual(localBranch, savedBranch);
        // A branch that changed its creation identity on either side is a new
        // generation. If the browser also edited its old copy, the two cannot be
        // combined into the replacement branch: report instead of guessing.
        if (!isSameConversationBranchIdentity(savedBranch, serverMap[id]) || !isSameConversationBranchIdentity(savedBranch, localBranch)) {
            if (localChanged) {
                // The server never touched this branch, so the browser's reset or edit is the only change to it.
                if (conversationValuesEqual(serverMap[id], savedBranch)) {
                    merged[id] = copyBranch(localBranch);
                    continue;
                }
                return { conflict: true };
            }
            merged[id] = copyBranch(serverMap[id]);
            continue;
        }
        merged[id] = mergeBranch(serverMap[id], localBranch, savedBranch);
        if (!merged[id]) return { conflict: true };
    }
    for (const id of Object.keys(localMap)) {
        if (isUnsafeObjectKey(id) || Object.hasOwn(serverMap, id)) {
            continue;
        }
        // A branch absent from the server was deleted there, or is a new local draft.
        if (Object.hasOwn(savedMap, id)) {
            continue;
        }
        merged[id] = copyBranch(localMap[id]);
    }
    return { branches: merged };
}

function mergeThread(serverThread, localThread, savedThread) {
    const merged = mergePlainFields(serverThread, localThread, savedThread, new Set(['branches', 'serverOperations']));
    const branches = mergeBranchMap(serverThread?.branches, localThread?.branches, savedThread?.branches);
    if (branches.conflict) {
        return { conflict: true };
    }
    if (Object.keys(branches.branches).length || isPlainConversationObject(localThread?.branches)) {
        merged.branches = branches.branches;
    }
    if (isSameConversationBranchIdentity(savedThread, localThread)) {
        if (isPlainConversationObject(localThread?.serverOperations)) {
            merged.serverOperations = cloneConversationValue(localThread.serverOperations);
        }
    }
    return { thread: merged };
}

function mergeCharacterMap(serverCharacters, localCharacters, savedCharacters) {
    const merged = isPlainConversationObject(serverCharacters) ? cloneConversationValue(serverCharacters) : {};
    const localMap = isPlainConversationObject(localCharacters) ? localCharacters : {};
    const savedMap = isPlainConversationObject(savedCharacters) ? savedCharacters : {};
    for (const key of Object.keys(merged)) {
        if (isUnsafeObjectKey(key)) delete merged[key];
    }
    for (const key of Object.keys(savedMap)) {
        if (isUnsafeObjectKey(key)) continue;
        if (!Object.hasOwn(localMap, key) && conversationValuesEqual(Object.hasOwn(merged, key) ? merged[key] : undefined, savedMap[key])) delete merged[key];
    }
    for (const key of Object.keys(localMap)) {
        if (isUnsafeObjectKey(key)) continue;
        const serverThread = Object.hasOwn(merged, key) ? merged[key] : undefined;
        const localThread = localMap[key];
        if (isPlainConversationObject(serverThread)) {
            const result = mergeThread(serverThread, localThread, Object.hasOwn(savedMap, key) ? savedMap[key] : undefined);
            if (result.conflict) {
                return { conflict: true };
            }
            merged[key] = result.thread;
            continue;
        }
        if (Object.hasOwn(savedMap, key)) {
            // The thread is gone from the server: a local deletion stands.
            continue;
        }
        merged[key] = cloneConversationValue(localThread);
    }
    return { characters: merged };
}

/**
 * Apply the scope a server-side DM delete reports to a copy of the store: the
 * removed threads, the replacement records, the group record and the
 * reminders it deleted. Used on the browser's copy and on its baseline alike,
 * so a deleted thread is neither a local edit nor a server change in the merge.
 */
export function applyConversationDeleteScope(store, scope) {
    if (!isPlainConversationObject(store) || !scope) return store;
    const next = cloneConversationValue(store);
    const keys = new Set(scope.removeKeys || []);
    if (isPlainConversationObject(next.characters)) {
        for (const key of Object.keys(next.characters)) {
            if (keys.has(key) || (scope.keyPrefix && key.startsWith(scope.keyPrefix))) delete next.characters[key];
        }
        for (const [key, record] of Object.entries(scope.replaceKeys || {})) next.characters[key] = cloneConversationValue(record);
    }
    if (isPlainConversationObject(next.legacyThreadPersonaAssignments)) {
        for (const key of keys) delete next.legacyThreadPersonaAssignments[key];
    }
    if (scope.groupId && Array.isArray(next.groups)) {
        next.groups = next.groups.filter(group => !(String(group?.id) === scope.groupId && String(group?.personaId || '').trim() === scope.personaId));
    }
    if (scope.reminderIds?.length && Array.isArray(next.reminders)) {
        const ids = new Set(scope.reminderIds);
        next.reminders = next.reminders.filter(reminder => !ids.has(reminder?.id));
    }
    return next;
}

/**
 * Makes room for threads the Litterbox put back: a thread the page opened there since the delete, never saved and
 * never used, is dropped from a copy of the store, so it is not taken for an edit that disagrees with the restore.
 */
export function dropUnusedConversationThreads(store, saved, scope) {
    if (!isPlainConversationObject(store?.characters) || !scope) return store;
    const next = cloneConversationValue(store);
    for (const [key, record] of Object.entries(next.characters)) {
        const restored = scope.keys?.includes(key) || (scope.keyPrefix && key.startsWith(scope.keyPrefix));
        if (!restored || Object.hasOwn(saved?.characters ?? {}, key)) continue;
        if (!holdsConversationContent({ ...record, settings: null })) delete next.characters[key];
    }
    return next;
}

function holdsConversationContent(record) {
    if (!isPlainConversationObject(record)) return false;
    if (isPlainConversationObject(record.settings) && Object.keys(record.settings).length) return true;
    if (record.memorySummary) return true;
    return Object.values(isPlainConversationObject(record.branches) ? record.branches : {})
        .some(branch => branch?.memorySummary || (Array.isArray(branch?.messages) && branch.messages.length));
}

/**
 * The record a deleted solo DM leaves behind when its pal has a Character
 * Schedule: the schedule, and nothing the pal could answer from (no settings,
 * no memory summary, no messages).
 */
export function isScheduleOnlyConversationRecord(record) {
    return isPlainConversationObject(record)
        && isPlainConversationObject(record.schedule)
        && (!record.settings || (isPlainConversationObject(record.settings) && !Object.keys(record.settings).length))
        && !record.memorySummary
        && Object.values(isPlainConversationObject(record.branches) ? record.branches : {})
            .every(branch => !branch?.memorySummary && !(Array.isArray(branch?.messages) && branch.messages.length));
}

/**
 * What a store change took away from the page's side: the thread keys that are
 * gone (or were emptied down to a schedule-only record) and the group ids that
 * are gone. A DM the page opened and never used is not in either list.
 */
export function listRemovedConversationTargets(before, after) {
    const characters = store => (isPlainConversationObject(store?.characters) ? store.characters : {});
    const groupIds = store => (Array.isArray(store?.groups) ? store.groups : []).map(group => String(group?.id || '')).filter(Boolean);
    const beforeCharacters = characters(before);
    const afterCharacters = characters(after);
    const threadKeys = Object.keys(beforeCharacters).filter(key => !Object.hasOwn(afterCharacters, key)
        || (isScheduleOnlyConversationRecord(afterCharacters[key]) && holdsConversationContent(beforeCharacters[key])));
    const remaining = new Set(groupIds(after));
    return { threadKeys, groupIds: groupIds(before).filter(id => !remaining.has(id)) };
}

/** True when a store change reported by `listRemovedConversationTargets` took away the thread the page has open. */
export function isDeletedConversationThread(detail, { activeKey = '', groupId = '' } = {}) {
    if (!activeKey) return false;
    if (groupId) return Array.isArray(detail?.groupIds) && detail.groupIds.includes(groupId);
    return Array.isArray(detail?.threadKeys) && detail.threadKeys.includes(activeKey);
}

/**
 * Merge the authoritative server store into the current browser store. Returns
 * null when both sides changed the same value differently; the caller keeps the
 * local edits and reports the conflict instead of saving over them.
 */
export function mergeConversationStore(serverStore, localStore, savedStore) {
    if (!isPlainConversationObject(serverStore)) {
        return cloneConversationValue(localStore);
    }
    if (!isPlainConversationObject(localStore) || !isPlainConversationObject(savedStore)) {
        return cloneConversationValue(serverStore);
    }
    const merged = { ...cloneConversationValue(serverStore) };
    const keys = new Set([...Object.keys(serverStore), ...Object.keys(localStore)]);
    for (const key of keys) {
        const serverValue = serverStore[key];
        const localValue = localStore[key];
        // A store absent at first login has not migrated browser storage yet.
        // The server adding its default false is not a competing migration.
        const savedValue = key === 'localStorageMigrated' && savedStore[key] === undefined ? false : savedStore[key];
        const localChanged = !conversationValuesEqual(localValue, savedValue);
        const serverChanged = !conversationValuesEqual(serverValue, savedValue);
        if (!localChanged) {
            continue;
        }
        if (!serverChanged) {
            merged[key] = cloneConversationValue(localValue);
            continue;
        }
        if (key === 'characters') {
            const result = mergeCharacterMap(serverStore.characters, localStore.characters, savedStore.characters);
            if (result.conflict) {
                return null;
            }
            merged.characters = result.characters;
            continue;
        }
        if (['reminders', 'groups'].includes(key) && [serverValue, localValue, savedValue ?? []].every(list =>
            Array.isArray(list) && list.every(entry => entry?.id) && new Set(list.map(messageId)).size === list.length)) {
            merged[key] = mergeMessageLists(serverValue, localValue, savedValue, Infinity);
            if (key === 'groups' && Array.isArray(merged[key])) {
                // A group the server removed (a DM delete) stays removed, even if this page changed it.
                const serverIds = new Set(serverValue.map(messageId));
                const savedIds = new Set((savedValue ?? []).map(messageId));
                merged[key] = merged[key].filter(group => serverIds.has(messageId(group)) || !savedIds.has(messageId(group)));
                // Members and name change only on the server (Edit members): its change stands although this page changed the record.
                const serverGroups = new Map(serverValue.map(group => [messageId(group), group]));
                const savedGroups = new Map((savedValue ?? []).map(group => [messageId(group), group]));
                merged[key] = merged[key].map(group => {
                    const server = serverGroups.get(messageId(group));
                    const saved = savedGroups.get(messageId(group));
                    if (!server || !saved) return group;
                    const next = { ...group };
                    for (const field of ['members', 'disabled_members', 'name']) {
                        if (conversationValuesEqual(server[field], saved[field])) continue;
                        if (Object.hasOwn(server, field)) next[field] = cloneConversationValue(server[field]);
                        else delete next[field];
                    }
                    return next;
                });
            }
            continue;
        }
        if (!conversationValuesEqual(localValue, serverValue)) {
            return null;
        }
    }
    // A stale page can hold a group thread key its baseline never recorded. Once
    // a Conversation-owned group record is removed by the merge, its keys are
    // orphaned; Roleplay groups never live in store.groups and must stay intact.
    const knownConversationGroupIds = new Set([
        ...(Array.isArray(savedStore.groups) ? savedStore.groups : []),
        ...(Array.isArray(localStore.groups) ? localStore.groups : []),
        ...(Array.isArray(serverStore.groups) ? serverStore.groups : []),
    ].map(group => String(group?.id || '')).filter(Boolean));
    const survivingGroupIds = new Set((Array.isArray(merged.groups) ? merged.groups : [])
        .map(group => String(group?.id || '')).filter(Boolean));
    if (isPlainConversationObject(merged.characters)) {
        for (const key of Object.keys(merged.characters)) {
            const groupId = groupIdFromThreadKey(key);
            if (groupId && knownConversationGroupIds.has(groupId) && !survivingGroupIds.has(groupId)) {
                delete merged.characters[key];
            }
        }
    }
    return merged;
}
