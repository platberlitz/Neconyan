import { randomUUID } from 'node:crypto';
import { describeServerWrite, setVisibility } from '../../public/scripts/chat-server-writes.js';
import { roleplayNativeHost } from '../endpoints/chats.js';
import { captureRoleplayStorageSourceLocked } from '../generation/roleplay-source.js';
import { commitSingleChatWriteLocked, reconcilePendingChatWrite } from '../roleplay-lifecycle.js';
import { confirmRoleplayAccount, roleplayAccountBase, roleplayHash, roleplayLease, saveRoleplayAccount, withRoleplayAccount } from '../roleplay-store.js';
import { cancelMemoryWork } from './cancel-work.js';
import { fail, hash, pendingReviewHolds, refKey, text } from './core.js';
import { mutateState, normalizeLocator, readChatShared, readStateShared } from './store.js';
import { loadCurrentStateSync } from './sources.js';
import { uiText } from '../../public/scripts/ui-text.js';

// These match system_messages' notice types. Narrator and assistant-message
// rows can be ordinary dialogue and are intentionally not included.
const notices = new Set(['help', 'welcome', 'empty', 'generic', 'comment', 'slash_commands',
    'formatting', 'hotkeys', 'macros', 'welcome_prompt', 'assistant_note']);
const protectedLocator = locator => locator.group ? { group: true, chat: locator.chat }
    : { group: false, chat: locator.chat, avatar: locator.avatar };

/** Restore only rows marked by the shipped Mewmory hiding paths. */
export function restoreMewmoryHidden(records, includes = () => true) {
    let restored = 0;
    const result = records.map((message, index) => {
        if (!index || message?.is_system !== true || message.extra?.mewmoryKeepHidden !== true || !includes(index - 1)
            || typeof message.is_user !== 'boolean' || message.extra?.tool_invocations
            || message.extra?.nn_generation_failed || notices.has(message.extra?.type)) return message;
        const extra = { ...message.extra };
        delete extra.mewmoryKeepHidden;
        restored++;
        return { ...message, is_system: false, extra };
    });
    return { records: result, restored };
}

/** Reopen only Mewmory-owned hides whose exact revisions still need review. Runs only when an open page asks (POST /api/mewmory/review/show), never in the background. */
export function restorePendingReviewVisibility(directories, locator, state) {
    const selector = current => {
        const held = pendingReviewHolds(current);
        const offset = current.inheritedTimeline?.length || 0;
        return index => {
            const ref = current.timeline[offset + index];
            return ref && held.has(refKey(ref));
        };
    };
    const includes = selector(state);
    if (!state.reviewBatches?.length || !readChatShared(directories, locator).messages.some((row, index) =>
        row.is_system && row.extra?.mewmoryKeepHidden === true && includes(index))) return;
    const base = roleplayAccountBase(directories);
    if (!base) return;
    return withRoleplayAccount(base, null, lease => {
        // Let the owner of an admitted chat write settle it. The held sources
        // stay in the job log for the next visibility pass.
        if (roleplayLease(lease).state.pending) return;
        const current = loadCurrentStateSync(directories, locator);
        if (current.branchId !== state.branchId || !current.reviewBatches?.length) return;
        const captured = captureRoleplayStorageSourceLocked(lease, protectedLocator(locator));
        if (captured.changed) saveRoleplayAccount(lease);
        const changed = restoreMewmoryHidden(captured.saved.records, selector(current));
        if (!changed.restored) return;
        const operationKey = 'mewmory-review-visibility:' + hash([current.branchId, captured.source, current.reviewBatches.map(batch => batch.id)]);
        return commitSingleChatWriteLocked(lease, { operationKey, sourceKind: 'storage', mode: 'update',
            source: captured.source, records: changed.records, backup: { deferBackup: true } }, roleplayNativeHost);
    });
}

/**
 * The held messages the saved chat now shows, as the hidden-state write an open page carries
 * (public/scripts/chat-server-writes.js), and how many held messages it still hides. A page that is behind
 * adopts from this even when its own ask changed nothing.
 */
export function heldReviewWrite(directories, locator, state) {
    if (!state.enabled || !state.reviewBatches?.length) return { write: null, shown: 0, hidden: 0 };
    const held = pendingReviewHolds(state);
    const offset = state.inheritedTimeline?.length || 0;
    const isHeld = index => {
        const ref = state.timeline[offset + index];
        return Boolean(ref && held.has(refKey(ref)));
    };
    const { metadata, messages } = readChatShared(directories, locator);
    const after = [{ chat_metadata: metadata }, ...messages];
    const visible = (row, index) => isHeld(index) && row.is_system !== true && row.extra?.mewmoryKeepHidden !== true;
    const before = after.map((row, index) => index && visible(row, index - 1) ? setVisibility(structuredClone(row), [true, true]) : row);
    return { write: describeServerWrite(before, after), shown: messages.filter(visible).length, hidden: restoreMewmoryHidden(after, isHeld).restored };
}

function settlePending(base, account) {
    const pending = withRoleplayAccount(base, account, lease => Boolean(roleplayLease(lease).state.pending));
    if (pending) reconcilePendingChatWrite({ ...base, ...account }, roleplayNativeHost);
}

function restoreLocked(lease, locator, initial) {
    const { state: protectedState, scope } = roleplayLease(lease);
    const restore = initial.visibilityRestore;
    if (!restore || restore.status === 'complete') return initial;
    if (initial.enabled || initial.branchId !== restore.branchId
        || protectedState.accountId !== restore.account.accountId || protectedState.dataEpoch !== restore.account.dataEpoch) {
        fail(uiText('This chat or account changed before hidden messages could be restored. Reload and try again.'), 409);
    }
    const resource = protectedState.resources[restore.instanceId];
    if (!resource || resource.kind !== 'chat' || resource.status !== 'live'
        || hash(resource.locator) !== hash(protectedLocator(locator))) {
        fail(uiText('The saved chat changed or no longer exists. Its hidden messages were not changed.'), 409);
    }
    const receiptKey = restore.attemptKey && roleplayHash([protectedState.accountId, 'chat-write', restore.attemptKey]);
    const receipt = receiptKey && protectedState.submissions[receiptKey];
    if (receipt) {
        if (receipt.state !== 'closed') fail(uiText('An earlier chat restoration must finish first.'), 409);
        return mutateState(scope.directories, locator, current => {
            if (current.visibilityRestore?.operationKey !== restore.operationKey || current.enabled) fail(uiText('Mewmory changed while restoring this chat.'), 409);
            Object.assign(current.visibilityRestore, { status: 'complete', error: '', restored: restore.attemptCount || 0,
                source: receipt.outcome, finishedAt: Date.now() });
        });
    }
    const captured = captureRoleplayStorageSourceLocked(lease, protectedLocator(locator));
    if (captured.saved.instanceId !== restore.instanceId) fail(uiText('The saved chat was replaced before messages could be restored.'), 409);
    if (captured.changed) saveRoleplayAccount(lease);
    const changed = restoreMewmoryHidden(captured.saved.records);
    if (!changed.restored) {
        return mutateState(scope.directories, locator, current => {
            if (current.visibilityRestore?.operationKey !== restore.operationKey || current.enabled) fail(uiText('Mewmory changed while restoring this chat.'), 409);
            Object.assign(current.visibilityRestore, { status: 'complete', error: '', restored: 0, finishedAt: Date.now() });
        });
    }
    // A changed source needs a fresh native attempt key; a key never names two writes.
    const attemptKey = 'mewmory-restore:' + hash([restore.operationKey, captured.source, randomUUID()]);
    mutateState(scope.directories, locator, current => {
        if (current.visibilityRestore?.operationKey !== restore.operationKey || current.enabled) fail(uiText('Mewmory changed while restoring this chat.'), 409);
        Object.assign(current.visibilityRestore, { status: 'pending', error: '', attemptKey,
            attemptSource: captured.source, attemptCount: changed.restored });
    });
    const result = commitSingleChatWriteLocked(lease, { operationKey: attemptKey, sourceKind: 'storage', mode: 'update',
        source: captured.source, records: changed.records, backup: { deferBackup: true } }, roleplayNativeHost);
    return mutateState(scope.directories, locator, current => {
        if (current.visibilityRestore?.operationKey !== restore.operationKey || current.enabled) fail(uiText('Mewmory changed while restoring this chat.'), 409);
        Object.assign(current.visibilityRestore, { status: 'complete', error: '', restored: changed.restored,
            source: result, finishedAt: Date.now() });
    });
}

function markFailure(directories, locator, operationKey, error) {
    try {
        mutateState(directories, locator, current => {
            if (!current.enabled && current.visibilityRestore?.operationKey === operationKey
                && current.visibilityRestore.status !== 'complete') {
                Object.assign(current.visibilityRestore, { status: 'failed',
                    error: 'Mewmory is off, but some messages could not be shown. Retry restoration.' });
            }
        }, undefined, { existingOnly: true });
    } catch (saveError) {
        console.warn('[Mewmory] Could not record pending message restoration:', saveError.message);
    }
    if (error) console.warn('[Mewmory] Message restoration needs attention:', error.message);
}

/** Disable and restore as a recoverable, account-bound operation. */
export function disableMewmory(base, locator, { account, branchId, revision, operationKey, sourceInstanceId }) {
    locator = normalizeLocator(locator);
    operationKey = text(operationKey, 'Disable request ID', 256);
    if (!account || !base.owner || typeof sourceInstanceId !== 'string' || !sourceInstanceId) {
        fail('Reload this chat before turning off Mewmory.', 409);
    }
    let admitted = false;
    try {
        settlePending(base, account);
        return withRoleplayAccount(base, account, lease => {
            confirmRoleplayAccount(lease);
            const { state: protectedState } = roleplayLease(lease);
            let memory = readStateShared(base.directories, locator);
            const previous = memory.visibilityRestore;
            if (previous?.operationKey === operationKey) {
                if (previous.instanceId !== sourceInstanceId || previous.branchId !== branchId) fail('This off request belongs to another chat.', 409);
                if (memory.enabled) fail(uiText('This earlier off request is no longer current. Reload the chat.'), 409);
                admitted = true;
                cancelMemoryWork(base.directories, locator, base.owner);
                return restoreLocked(lease, locator, memory);
            }
            if (previous && previous.status !== 'complete') fail(uiText('Finish restoring hidden messages before changing Mewmory.'), 409);
            if (!Number.isSafeInteger(revision) || revision !== memory.revision || branchId !== memory.branchId) {
                fail(uiText('Mewmory changed somewhere else. Reload before turning it off.'), 409);
            }
            const captured = captureRoleplayStorageSourceLocked(lease, protectedLocator(locator));
            if (captured.saved.instanceId !== sourceInstanceId) fail(uiText('The saved chat was replaced. Reload before turning off Mewmory.'), 409);
            if (captured.changed) saveRoleplayAccount(lease);
            memory = mutateState(base.directories, locator, current => {
                current.enabled = false;
                current.preview = null;
                current.lastDisableId = operationKey;
                if (current.processing?.status === 'running') Object.assign(current.processing, { status: 'cancelled', finishedAt: Date.now() });
                current.visibilityRestore = { status: 'pending', operationKey, branchId: current.branchId,
                    account: { accountId: protectedState.accountId, dataEpoch: protectedState.dataEpoch },
                    instanceId: captured.saved.instanceId, startedAt: Date.now() };
            }, memory.revision);
            admitted = true;
            cancelMemoryWork(base.directories, locator, base.owner);
            return restoreLocked(lease, locator, memory);
        });
    } catch (error) {
        if (admitted) markFailure(base.directories, locator, operationKey, error);
        throw error;
    }
}

/** Turns Mewmory off in a blank story. It never hides passages there, so there is nothing to show again and the story is not written. */
export function stopStandaloneMemory({ owner, directories }, locator, revision) {
    if (!Number.isSafeInteger(revision) || revision !== readStateShared(directories, locator).revision) {
        fail(uiText('Mewmory changed somewhere else. Reload before turning it off.'), 409);
    }
    const state = mutateState(directories, locator, current => {
        current.enabled = false;
        current.preview = null;
        if (current.processing?.status === 'running') Object.assign(current.processing, { status: 'cancelled', finishedAt: Date.now() });
    }, revision);
    cancelMemoryWork(directories, locator, owner);
    return state;
}

/** Retry the single durable unfinished intent; never guess a new account or chat. */
export function resumeVisibilityRestore(base, locator) {
    locator = normalizeLocator(locator);
    const initial = readStateShared(base.directories, locator);
    const pending = initial.visibilityRestore;
    if (!pending || pending.status === 'complete' || initial.enabled) return initial;
    try {
        settlePending(base, pending.account);
        return withRoleplayAccount(base, pending.account, lease => {
            cancelMemoryWork(base.directories, locator, base.owner);
            return restoreLocked(lease, locator, readStateShared(base.directories, locator));
        });
    } catch (error) {
        markFailure(base.directories, locator, pending.operationKey, error);
        throw error;
    }
}
