import path from 'node:path';
import { uiText } from '../../public/scripts/ui-text.js';
import { roleplayError, roleplayLease, withRoleplayAccount } from '../roleplay-store.js';
import { assertNothingMissedLocked, chatEntries, filesOf, plainFile, planChatSteps, putBackMissing, removeCopiedExtras, runChatStepLocked, savedStories } from './chat-files.js';
import { captureItem } from './disposal.js';
import { changeGroupLocked, groupFile, groupOfChat } from './group-list.js';
import { commitItemLocked, payloadIntact, readAllItems } from './store.js';

const locatorOf = ({ group, chat, avatar }) => ({ group, chat, avatar });

/**
 * Copies one chat with its memory and sidecar. Nothing is deleted yet.
 * @param {{base: any, locator: {group: boolean, chat: string, avatar: string|null}, groupId?: string|null, operationKey?: string|null, batch?: string}} options
 */
export async function captureChat({ base, locator, groupId = null, operationKey = null, batch }) {
    const { directories } = base;
    const { entries, owner } = withRoleplayAccount(base, null, lease => ({
        entries: chatEntries(directories, roleplayLease(lease).state, [locator]),
        owner: locator.group ? groupOfChat(directories, locator.chat, groupId) : null,
    }));
    return captureItem({
        directories,
        kind: locator.group ? 'group-chat' : 'chat',
        label: locator.chat,
        batch,
        entries,
        origin: { ...locatorOf(locator), groupId: owner?.groupId ?? null, position: owner?.position ?? null, operationKey },
        describe: item => ({ mewmory: savedStories(item), counts: { chats: filesOf(item, 'chat').length } }),
    });
}

/** The last look before the delete: everything there now has been copied, and nothing has changed. */
export function beginChatDeleteLocked(lease, item) {
    assertNothingMissedLocked(lease, item, chatEntries(item.directories, roleplayLease(lease).state, [locatorOf(item.manifest.origin)]));
    item.deleting = true;
}

export function finishChatDeleteLocked(lease, item) {
    removeCopiedExtras(item);
    return commitItemLocked(lease, item);
}

/** A chat needs its character or group to go back to. */
export function assertOwner(item) {
    const { group, avatar, groupId } = item.manifest.origin;
    const kind = group ? 'group' : 'character';
    const known = group ? groupId !== null : Boolean(avatar);
    if (known && plainFile(group ? groupFile(item.directories, groupId) : path.join(item.directories.characters, avatar))) return;
    const kept = known && readAllItems(item.directories).items.find(({ manifest }) => manifest.kind === kind && manifest.state === 'committed'
        && (group ? manifest.origin.groupId === groupId : manifest.origin.avatar === avatar));
    if (kept) {
        const error = roleplayError('LITTERBOX_OWNER_IN_LITTERBOX', `Restore the ${kind} first. ${kept.manifest.label} is in the Litterbox too.`, 409);
        throw Object.assign(error, { owner: kept.id });
    }
    throw roleplayError('LITTERBOX_OWNER_GONE', group
        ? uiText('The group this chat belongs to is gone, so it cannot be restored. You can still download it.')
        : uiText('The character this chat belongs to is gone, so it cannot be restored. You can still download it.'), 409);
}

function planRestoreLocked(lease, item) {
    assertOwner(item);
    const { label, origin } = item.manifest;
    const [file] = filesOf(item, 'chat');
    if (!file || !payloadIntact(item, file)) {
        throw roleplayError('LITTERBOX_PAYLOAD_DAMAGED', `The kept copy of ${label} is damaged, so it cannot be restored.`, 409);
    }
    const steps = planChatSteps(lease, item);
    if (origin.group) steps.push({ role: 'group-list', files: [] });
    return { steps, ...restoredName(item, steps) };
}

function restoredName(item, steps) {
    const { chat } = steps.find(step => step.role === 'chat');
    return { name: chat, renamedFrom: chat === item.manifest.origin.chat ? null : item.manifest.origin.chat };
}

function runRestoreStepLocked(lease, item, step, context) {
    const { restore, origin } = item.manifest;
    if (step.role !== 'group-list') {
        const result = runChatStepLocked(lease, item, step, context);
        // The name can still have been taken between the plan and this step.
        if (step.role === 'chat') Object.assign(restore, restoredName(item, restore.steps));
        return result;
    }
    if (restore.steps.find(entry => entry.role === 'chat').result?.kept) return;
    changeGroupLocked(lease, step, origin.groupId, group => {
        const chats = Array.isArray(group.chats) ? group.chats : [];
        if (chats.some(chat => String(chat) === restore.name)) return null;
        return { ...group, chats: chats.toSpliced(origin.position ?? chats.length, 0, restore.name) };
    });
}

export const chatKind = Object.freeze({
    planRestoreLocked,
    runRestoreStepLocked,
    finishDeleteLocked: (lease, item) => removeCopiedExtras(item),
    putBackMissingLocked: (lease, item) => putBackMissing(item),
});
