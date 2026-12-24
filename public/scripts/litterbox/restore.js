import { renameCharacter, selectCharacterById } from '../../script.js';
import { t, translate } from '../i18n.js';
import { formatLocaleSlots } from '../localization-format.js';
import { getOperationClient } from '../operations-client.js';
import { shownError } from '../shown-error.js';
import { uiText } from '../ui-text.js';
import { downloadLitterboxItem, litterboxRequest } from './api.js';
import { choose, tell } from './dialogs.js';
import { applyRestoreAnswer, findCharacter } from './links.js';
import { litterboxToast } from './toast.js';
import { itemName, kindName, reportLines, restoredMessage } from './wording.js';

const notRestored = name => formatLocaleSlots(translate('${0} was not restored', 'scoped.litterbox.not_restored'), name);

/** Items with many chats come back through a saved job, which goes on when the page closes. */
async function requestRestore(row, options) {
    // The server joins the kept thread with the one it holds now, so the page's last edits go there first.
    if (row.kind.startsWith('conversation-')) await (await import('../neconyan-conversation/store-sync.js')).flushConversationStore();
    if (!row.large) return litterboxRequest('/restore', { id: row.id, options });
    const client = await getOperationClient();
    const record = await client.run('litterbox-restore', { id: row.id, options }, { scope: `litterbox-restore:${row.id}`, releaseFinished: true });
    if (record?.state !== 'completed') throw Object.assign(new Error(record?.error?.message || uiText('The restore stopped.')), { code: record?.error?.code ?? null });
    return record.result;
}

async function openCharacter(avatar) {
    const index = findCharacter(avatar);
    if (index >= 0) await selectCharacterById(index);
}

async function openStory(id) {
    if (!id) return;
    await globalThis.NeconyanModeLifecycle?.story?.openStory?.(id);
}

/** The name is taken by another character: put only the chats back, or give the live one another name first. */
async function resolveTakenName(row, quiet) {
    if (row.kind !== 'character' || !row.origin) {
        await tell(notRestored(row.label), [t`Something with the same name is already in place. Rename or delete that one first, then restore.`]);
        return null;
    }
    const { label } = row;
    const choice = await choose({
        title: formatLocaleSlots(translate('You already have ${0}', 'scoped.litterbox.already_have'), label),
        text: t`Nothing was changed. How should this one come back?`,
        choices: [
            ...(row.counts?.chats ? [{ value: 'chats', label: t`Put its chats back under the ${label} you have now` }] : []),
            { value: 'rename', label: t`Rename the ${label} you have now, then restore` },
        ],
    });
    if (choice === 'chats') return restoreRow(row, { options: { chatsOnly: true }, quiet });
    if (choice !== 'rename') return null;
    await openCharacter(row.origin.avatar);
    return await renameCharacter() ? restoreRow(row, { quiet }) : null;
}

async function explainFailure(row, error, { quiet, findRow }) {
    const { label } = row;
    if (error.code === 'LITTERBOX_NAME_TAKEN') return resolveTakenName(row, quiet);
    if (error.code === 'LITTERBOX_ITEM_GONE') {
        litterboxToast(t`${itemName(row)} is no longer in the Litterbox.`, { type: 'info' });
        return null;
    }
    if (error.code === 'LITTERBOX_OWNER_IN_LITTERBOX') {
        const owner = findRow?.(error.owner) ?? { id: error.owner, label: '', kind: row.kind === 'group-chat' ? 'group' : 'character' };
        const name = owner.label || kindName(owner.kind);
        const first = formatLocaleSlots(translate('Restore ${0} first', 'scoped.litterbox.restore_first'), name);
        const choice = await choose({
            title: first, text: t`${itemName(row)} belongs to ${name}, who is also in the Litterbox.`,
            choices: [{ value: 'owner', label: first }],
        });
        if (!choice || !await restoreRow(owner, { quiet, findRow })) return null;
        return restoreRow(row, { quiet, findRow });
    }
    if (error.code === 'LITTERBOX_OWNER_GONE' || error.code === 'LITTERBOX_PAYLOAD_DAMAGED') return offerDownload(row, shownError(error));
    if (['LITTERBOX_LIBRARY_FULL', 'LITTERBOX_CONVERSATION_FULL', 'LITTERBOX_CONVERSATION_CHANGED', 'LITTERBOX_ACCOUNT_CHANGED', 'LITTERBOX_NO_ROOM'].includes(error.code)) {
        await tell(notRestored(itemName(row)), [shownError(error)]);
        return null;
    }
    console.error('[Litterbox] Restore failed', error);
    return offerDownload(row, t`Could not restore ${label}. Nothing was changed. Try again; if it keeps happening, download the files instead.`);
}

async function offerDownload(row, text) {
    const choice = await choose({ title: notRestored(itemName(row)), text, choices: [{ value: 'download', label: t`Download files` }] });
    if (choice) await downloadRow(row);
    return null;
}

export async function downloadRow(row) {
    try { await downloadLitterboxItem(row); } catch (error) {
        console.error('[Litterbox] Download failed', error);
        litterboxToast(t`The files could not be downloaded. Try again.`, { type: 'error' });
    }
}

/**
 * Restores one item and says what came back. Resolves to the server's answer, or null when nothing was restored.
 * `row` is a list row or the receipt of a delete.
 */
export async function restoreRow(row, { options, quiet = false, findRow = null, beforeOpen = null } = {}) {
    let answer;
    try { answer = await requestRestore(row, options); } catch (error) { return explainFailure(row, error, { quiet, findRow }); }
    try { await applyRestoreAnswer(answer); } catch (error) {
        console.error('[Litterbox] The links of a restored item are not back yet', error);
        litterboxToast(t`${itemName(answer)} is back, but not all its links yet. Open the Litterbox again to finish them.`, { type: 'warning' });
        return answer;
    }
    const lines = reportLines(answer);
    const message = restoredMessage(answer);
    if (lines.length) await tell(message, lines);
    else if (!quiet) {
        const actions = answer.kind === 'character'
            ? [{ label: t`Open`, run: async () => { await beforeOpen?.(); await openCharacter(answer.origin.avatar); } }]
            : answer.kind === 'story' && answer.recordId
                ? [{ label: t`Open`, run: async () => { await beforeOpen?.(); await openStory(answer.recordId); } }]
                : null;
        litterboxToast(message, actions ? { actions } : {});
    }
    return answer;
}
