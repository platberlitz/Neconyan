import { t } from '../i18n.js';
import { litterboxTimer } from '../litterbox-policy.js';
import { h } from '../notebooks/dom.js';
import { Popup, POPUP_RESULT, POPUP_TYPE } from '../popup.js';
import { confirmLoss } from './dialogs.js';
import { loadLitterboxStyles } from './styles.js';
import { timerName } from './wording.js';

/** 'You can restore it from the Litterbox for 30 days.' */
export function keptText(count = 1) {
    const days = litterboxTimer();
    if (days === null) return count === 1 ? t`It stays in the Litterbox until you delete it there.` : t`They stay in the Litterbox until you delete them there.`;
    return count === 1 ? t`You can restore it from the Litterbox for ${timerName(days)}.` : t`You can restore them from the Litterbox for ${timerName(days)}.`;
}

/**
 * The one dialog for every delete the Litterbox covers. The title and lines may hold the user's own names.
 * Resolves to null when things stay as they are, otherwise to `{ ticked }`.
 */
export async function askToMove({ title, lines = [], count = 1, checkbox = '', extra = null }) {
    await loadLitterboxStyles();
    const box = checkbox && h('input', { type: 'checkbox', id: 'nn-litterbox-also' });
    const content = h('div', { class: 'nn-litterbox-ask', 'data-i18n-ignore': '' },
        h('h3', { text: title }), extra, lines.map(line => h('p', { text: line })), h('p', { text: keptText(count) }),
        box ? h('label', { class: 'checkbox_label', for: 'nn-litterbox-also' }, box, h('span', { text: checkbox })) : null);
    let ticked = false;
    const popup = new Popup(content, POPUP_TYPE.CONFIRM, null, { okButton: t`Move to Litterbox`, cancelButton: t`Keep`, onClosing: () => { ticked = Boolean(box?.checked); return true; } });
    return await popup.show() === POPUP_RESULT.AFFIRMATIVE ? { ticked } : null;
}

export async function askWithoutRoom() {
    await loadLitterboxStyles();
    return confirmLoss({ title: t`Delete it for good instead?`, text: t`There is no room on the server to keep a copy in the Litterbox.`, action: t`Delete for good` });
}
