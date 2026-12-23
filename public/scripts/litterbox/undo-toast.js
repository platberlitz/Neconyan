import { t } from '../i18n.js';
import { litterboxToast } from './toast.js';
import { kindName } from './wording.js';

const UNDO_MS = 8000;

/** 'Alice moved to the Litterbox.' with Undo and a way in. The restore code only loads when Undo is pressed. */
export function showUndoToast(items) {
    const message = items.length === 1 ? t`${items[0].label || kindName(items[0].kind)} moved to the Litterbox.` : t`${items.length} items moved to the Litterbox.`;
    return litterboxToast(message, {
        timeOut: UNDO_MS,
        actions: [
            { label: t`Undo`, run: () => undo(items) },
            { label: t`Open Litterbox`, run: async () => (await import('./index.js')).openLitterbox() },
        ],
    });
}

async function undo(items) {
    try {
        const { restoreRow } = await import('./restore.js');
        let restored = 0;
        for (const item of items) if (await restoreRow(item, { quiet: items.length > 1 })) restored++;
        if (items.length > 1) {
            if (restored === items.length) litterboxToast(t`${restored} items restored.`);
            else litterboxToast(t`${restored} of ${items.length} restored. The rest are still in the Litterbox.`, { type: 'warning' });
        }
    } catch (error) {
        console.error('[Litterbox] Undo failed', error);
        litterboxToast(t`Undo did not work. Your items are still in the Litterbox.`, { type: 'error' });
    }
}
