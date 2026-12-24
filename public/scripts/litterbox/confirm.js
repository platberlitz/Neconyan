import { getCurrentLocale, t, translate } from '../i18n.js';
import { litterboxTimer } from '../litterbox-policy.js';
import { formatInterfaceCount } from '../localization-format.js';
import { h } from '../notebooks/dom.js';
import { Popup, POPUP_RESULT, POPUP_TYPE } from '../popup.js';
import { confirmLoss, lossText } from './dialogs.js';
import { loadLitterboxStyles } from './styles.js';
import { lossOf } from './wording.js';

const FOR_GOOD = 100;

/** 'You can restore it from the Litterbox for 30 days.' */
export function keptText(count = 1) {
    const days = litterboxTimer();
    if (days === null) return count === 1 ? t`It stays in the Litterbox until you delete it there.` : t`They stay in the Litterbox until you delete them there.`;
    return formatInterfaceCount(count === 1 ? 'litterbox_keep_one' : 'litterbox_keep_many', days, { translate, getCurrentLocale });
}

/**
 * The one dialog for every delete the Litterbox covers. The title and lines may hold the user's own names.
 * `gone` offers a delete for good, which always asks again first: what `lossOf` needs, or a function that gets the
 * box's answer and returns that. Resolves to null when things stay as they are, otherwise to `{ ticked, forGood }`,
 * where `forGood` holds what to say once it is done.
 */
export async function askToMove({ title, lines = [], count = 1, checkbox = '', extra = null, gone = null }) {
    await loadLitterboxStyles();
    const box = checkbox && h('input', { type: 'checkbox', id: 'nn-litterbox-also' });
    const content = h('div', { class: 'nn-litterbox-ask', 'data-i18n-ignore': '' },
        h('h3', { text: title }), extra, lines.map(line => h('p', { text: line })), h('p', { text: keptText(count) }),
        box ? h('label', { class: 'checkbox_label', for: 'nn-litterbox-also' }, box, h('span', { text: checkbox })) : null);
    let ticked = false;
    const popup = new Popup(content, POPUP_TYPE.CONFIRM, null, {
        okButton: t`Move to Litterbox`, cancelButton: translate('Keep', 'scoped.litterbox.keep'),
        customButtons: gone ? [{ text: t`Delete for good`, result: FOR_GOOD, classes: ['nn-litterbox-gone'] }] : null,
        onClosing: () => { ticked = Boolean(box?.checked); return true; },
    });
    const result = await popup.show();
    if (result === POPUP_RESULT.AFFIRMATIVE) return { ticked, forGood: null };
    if (!gone || result !== FOR_GOOD) return null;
    const loss = lossOf(typeof gone === 'function' ? await gone(ticked) : gone);
    const sure = await confirmLoss({ title: loss.title, text: lossText(loss, { skips: true }), action: t`Delete for good` });
    return sure ? { ticked, forGood: { done: loss.done, count: loss.count } } : null;
}

export async function askWithoutRoom() {
    await loadLitterboxStyles();
    return confirmLoss({ title: t`Delete it for good instead?`, text: t`There is no room on the server to keep a copy in the Litterbox.`, action: t`Delete for good` });
}
