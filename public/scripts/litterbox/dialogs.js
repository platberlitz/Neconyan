import { t, translate } from '../i18n.js';
import { h } from '../notebooks/dom.js';
import { Popup, POPUP_RESULT, POPUP_TYPE } from '../popup.js';

const body = (title, ...lines) => h('div', { class: 'nn-litterbox-ask', 'data-i18n-ignore': '' },
    h('h3', { text: title }), lines.filter(Boolean).map(line => h('p', { text: line })));

// This question can open under the button that asked for it, so the second press of a double tap must not answer it.
const DOUBLE_TAP_MS = 400;

/** Asks before anything is lost. Enter, Escape and the focus all keep things as they are. */
export async function confirmLoss({ title, text, action, keep = translate('Keep', 'scoped.litterbox.keep') }) {
    // Counted from when the question is on screen; until then no press can be meant for it.
    let shownAt = Infinity;
    const popup = new Popup(body(title, text), POPUP_TYPE.CONFIRM, null, {
        okButton: action, cancelButton: keep, defaultResult: POPUP_RESULT.NEGATIVE,
        onOpen: () => { shownAt = performance.now(); },
        onClosing: closing => {
            if (closing.result !== POPUP_RESULT.AFFIRMATIVE || performance.now() - shownAt >= DOUBLE_TAP_MS) return true;
            closing.cancelButton.focus();
            return false;
        },
    });
    popup.okButton.classList.add('nn-litterbox-danger');
    return await popup.show() === POPUP_RESULT.AFFIRMATIVE;
}

/** What a delete for good takes, and where a copy may still be. `removes` is a whole sentence, `copies` is 'chats', 'settings' or empty. */
export function lossText({ removes = '', copies = '' }, { skips = false } = {}) {
    const elsewhere = {
        chats: t`Chat backups and backups you made yourself may still hold a copy.`,
        settings: t`Settings backups and backups you made yourself may still hold a copy.`,
    };
    return [
        skips ? t`This skips the Litterbox and cannot be undone.` : t`This cannot be undone.`,
        removes,
        elsewhere[copies] ?? t`Backups you made yourself may still hold a copy.`,
    ].filter(Boolean).join(' ');
}

export async function tell(title, lines) {
    await new Popup(body(title, ...lines), POPUP_TYPE.TEXT, '', { okButton: t`Close` }).show();
}

/** Resolves to the chosen value, or null. */
export async function choose({ title, text, choices }) {
    const picks = choices.map((choice, index) => ({ text: choice.label, result: 100 + index, classes: ['nn-litterbox-choice'] }));
    const popup = new Popup(body(title, text), POPUP_TYPE.TEXT, '', { okButton: t`Cancel`, customButtons: picks, defaultResult: POPUP_RESULT.CANCELLED });
    popup.dlg.classList.add('nn-litterbox-choices');
    const result = Number(await popup.show());
    return choices[result - 100]?.value ?? null;
}
