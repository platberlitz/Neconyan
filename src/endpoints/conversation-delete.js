/**
 * Conversation Mode REST API - DM delete
 *
 * Deleting a DM changes the server's own latest copy of the Conversation store
 * in one write and takes no client version: a page that has fallen behind still
 * deletes what it shows, and nothing the page holds is trusted. Open jobs for the
 * deleted threads are cancelled, so no reply or automatic message can recreate
 * them (a job in flight is also refused by the server's own checks, because the
 * thread it targets no longer exists or was replaced).
 */

import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { moveConversationThreads } from '../litterbox/kinds.js';
import { getSettingsVersion } from '../settings-version.js';
import { getJob, isTerminal, listJobs, requestCancellation } from '../jobs/store.js';
import { abortJob } from '../jobs/runner.js';
import {
    getConversationThreadKey,
    readConversationStoreForWrite,
    readUserSettingsWithStatus,
    saveConversationStore,
} from './conversation-store.js';
import { normalizeConversationGroupRecord } from './conversation-groups.js';
import { normalizeConversationSettings } from './conversation-generation.js';
import { createConversationBranch } from './conversation-threads.js';
import {
    getConversationPersonaId,
    hasOwn,
    isObject,
    scopeConversationStorageKey,
    seedConversationReadBoundary,
    unScopeConversationStorageKey,
} from './conversation-utils.js';

const normalizeGroupRecord = group => normalizeConversationGroupRecord(group, normalizeConversationSettings);
const CANCEL_REASON = 'The Conversation DM was deleted.';

/** The test the automation worker uses to decide whose reminder it is. */
const samePersona = (reminder, personaId) => String(reminder?.personaId || '') === String(personaId || '');

/** The record a deleted solo DM leaves when its pal has a Character Schedule: the schedule, nothing to answer from. */
function isScheduleOnlyRecord(record) {
    return isObject(record) && isObject(record.schedule)
        && (!record.settings || (isObject(record.settings) && !Object.keys(record.settings).length))
        && !record.memorySummary
        && Object.values(isObject(record.branches) ? record.branches : {})
            .every(branch => !branch?.memorySummary && !(Array.isArray(branch?.messages) && branch.messages.length));
}

function createKeptScheduleRecord(schedule) {
    const branch = createConversationBranch('Main', 'main');
    seedConversationReadBoundary(branch);
    return { settings: {}, schedule, activeBranchId: 'main', branches: { main: branch } };
}

/**
 * Stop every open Conversation job that `predicate(job)` selects, and the work below it. A failure is logged, never thrown:
 * the store edit that called this has already been saved.
 */
export function cancelConversationJobsWhere(request, predicate, { reason }) {
    const directories = request.user.directories;
    const owner = request.user.profile?.handle;
    try {
        for (const job of listJobs(directories, { owner, includeDismissed: true })) {
            const id = job.target?.kind === 'conversation' ? job.target.id : null;
            if (typeof id !== 'string' || isTerminal(job)) continue;
            if (!predicate(job)) continue;
            try {
                const requested = requestCancellation(directories, job.id, { reason });
                const pending = [requested.job.id];
                const visited = new Set();
                for (const jobId of pending) {
                    if (visited.has(jobId)) continue;
                    visited.add(jobId);
                    const current = getJob(directories, jobId);
                    if (!current || current.owner !== owner) continue;
                    pending.push(...(current.children ?? []));
                    abortJob(jobId);
                }
            } catch (error) {
                console.error(`Conversation jobs (${reason}): a job could not be cancelled`, error);
            }
        }
    } catch (error) {
        console.error(`Conversation jobs (${reason}): jobs could not be listed`, error);
    }
}

/** Stop every open job whose target is one of the deleted or replaced threads, and the work below it. */
function cancelJobsForDeletedThreads(request, scope) {
    const replaced = new Set(Object.keys(scope.replaceKeys));
    const removed = new Set(scope.removeKeys);
    cancelConversationJobsWhere(request, job => {
        const id = job.target.id;
        return removed.has(id) || replaced.has(id) || Boolean(scope.keyPrefix && id.startsWith(scope.keyPrefix));
    }, { reason: CANCEL_REASON });
}

/**
 * Delete a solo DM (`avatar`) or a group DM (`groupId`) for one persona. With `litterbox` the removed threads are kept there.
 * @returns {Promise<{ changed: boolean, scope: object, store: object, version: number, litterbox?: object } | { ok: false, status: number, body: object }>}
 */
export async function deleteConversationThreads(request, { avatar = '', groupId = '', personaId = '', litterbox = false, batch } = {}) {
    const persona = getConversationPersonaId(personaId);
    const settings = readUserSettingsWithStatus(request);
    if (!settings.ok) return { ok: false, status: 500, body: { error: 'settings_read_failed' } };
    const version = getSettingsVersion(settings.data);
    // This read, the edit and the save below run in one tick, so there is nothing to retry.
    const context = readConversationStoreForWrite(request, version, normalizeGroupRecord);
    if (!context.ok) return context;
    const { store } = context;
    const scope = { removeKeys: [], keyPrefix: '', groupId: '', personaId: persona, reminderIds: [], replaceKeys: {} };
    let changed = false;
    // Exactly what this delete takes out of the store, for the Litterbox.
    const removed = { characters: {}, legacyAssignments: {}, group: null, reminders: [] };
    const keep = key => {
        const record = store.characters[key];
        for (const branch of Object.values(isObject(record?.branches) ? record.branches : {})) {
            if (isObject(branch)) branch.lifetimeSeed ??= randomUUID();
        }
        removed.characters[key] = record;
        if (store.legacyThreadPersonaAssignments[key]) removed.legacyAssignments[key] = store.legacyThreadPersonaAssignments[key];
    };

    if (groupId) {
        const unscopedPrefix = `group:${groupId}:`;
        scope.groupId = groupId;
        scope.keyPrefix = scopeConversationStorageKey(unscopedPrefix, persona);
        for (const key of Object.keys(store.characters)) {
            const local = unScopeConversationStorageKey(key, persona);
            const legacy = persona && unScopeConversationStorageKey(key, '') !== null && key.startsWith(unscopedPrefix)
                && String(store.legacyThreadPersonaAssignments[key] || '').trim() === persona;
            if ((local !== null && local.startsWith(unscopedPrefix)) || legacy) {
                scope.removeKeys.push(key);
                keep(key);
                delete store.characters[key];
                delete store.legacyThreadPersonaAssignments[key];
                changed = true;
            }
        }
        const isDeleted = group => String(group?.id) === groupId && getConversationPersonaId(group?.personaId) === persona;
        removed.group = store.groups.find(isDeleted) ?? null;
        const remaining = store.groups.filter(group => !isDeleted(group));
        if (remaining.length !== store.groups.length) {
            store.groups = remaining;
            changed = true;
        }
        for (const reminder of store.reminders) {
            if (String(reminder?.groupId || '') === groupId && samePersona(reminder, persona)) scope.reminderIds.push(reminder.id);
        }
    } else {
        const soloKey = getConversationThreadKey(avatar, '', persona);
        const record = hasOwn(store.characters, soloKey) ? store.characters[soloKey] : undefined;
        if (isObject(record?.schedule)) {
            // The Character Schedule is kept (group DMs read it); everything else of this DM goes.
            if (!isScheduleOnlyRecord(record)) {
                keep(soloKey);
                store.characters[soloKey] = createKeptScheduleRecord(record.schedule);
                scope.replaceKeys[soloKey] = store.characters[soloKey];
                changed = true;
            }
        } else {
            scope.removeKeys.push(soloKey);
            if (record !== undefined) {
                keep(soloKey);
                delete store.characters[soloKey];
                delete store.legacyThreadPersonaAssignments[soloKey];
                changed = true;
            }
        }
        // An unscoped legacy thread assigned to this persona is this persona's DM too; an unassigned one may belong to another.
        const legacyKey = persona ? getConversationThreadKey(avatar, '', '') : '';
        if (legacyKey && legacyKey !== soloKey && hasOwn(store.characters, legacyKey)
            && String(store.legacyThreadPersonaAssignments[legacyKey] || '').trim() === persona) {
            scope.removeKeys.push(legacyKey);
            keep(legacyKey);
            delete store.characters[legacyKey];
            delete store.legacyThreadPersonaAssignments[legacyKey];
            changed = true;
        }
        for (const reminder of store.reminders) {
            if (!reminder?.fired && reminder?.avatar === avatar && !reminder?.groupId && samePersona(reminder, persona)) scope.reminderIds.push(reminder.id);
        }
    }
    if (scope.reminderIds.length) {
        const ids = new Set(scope.reminderIds);
        removed.reminders = store.reminders.filter(reminder => ids.has(reminder?.id));
        store.reminders = store.reminders.filter(reminder => !ids.has(reminder?.id));
        changed = true;
    }
    if (!changed) return { changed: false, scope, store, version };

    // Trusted: this route edits the server's own copy, cloned above and saved in this tick, with no store from the browser in it.
    // That is what the memory guard (which restores server memory over a browser-sent store) must not do here: it would copy the deleted DM's memory back.
    const save = () => saveConversationStore(request, store, version, { trustedConversationEffects: true, settingsSnapshot: context.snapshot });
    const { directories } = request.user;
    const { saved, litterbox: receipt } = litterbox
        ? await moveConversationThreads({
            base: { owner: request.user.profile?.handle ?? path.basename(directories.root), directories },
            threads: { avatar, groupId, personaId: persona, removed, batch }, save,
        })
        : { saved: await save() };
    if (!saved.ok) return { ok: false, status: saved.status || 500, body: saved.body || { error: 'save_failed' } };
    for (const key of Object.keys(scope.replaceKeys)) scope.replaceKeys[key] = saved.store.characters[key];
    cancelJobsForDeletedThreads(request, scope);
    return { changed: true, scope, store: saved.store, version: saved.version, ...(receipt ? { litterbox: receipt } : {}) };
}
