import { t } from '../i18n.js';
import { h } from '../notebooks/dom.js';
import { Popup, POPUP_RESULT, POPUP_TYPE } from '../popup.js';

const body = (title, ...lines) => h('div', { class: 'nn-litterbox-ask', 'data-i18n-ignore': '' },
    h('h3', { text: title }), lines.filter(Boolean).map(line => h('p', { text: line })));

/** Asks before anything is lost. Enter, Escape and the focus all keep things as they are. */
export async function confirmLoss({ title, text, action, keep = t`Keep` }) {
    const popup = new Popup(body(title, text), POPUP_TYPE.CONFIRM, null, { okButton: action, cancelButton: keep, defaultResult: POPUP_RESULT.NEGATIVE });
    popup.okButton.classList.add('nn-litterbox-danger');
    return await popup.show() === POPUP_RESULT.AFFIRMATIVE;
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
