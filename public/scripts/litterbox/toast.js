import { h } from '../notebooks/dom.js';
import { fixToastrForDialogs } from '../popup.js';

/** A toast whose text holds the user's own words, so the run-time localiser leaves it alone. It may carry buttons. */
export function litterboxToast(message, { type = 'success', actions = [], timeOut = 6000 } = {}) {
    // A dialog on its way out would take the message with it.
    fixToastrForDialogs();
    const toast = globalThis.toastr?.[type]?.('', '', { timeOut, extendedTimeOut: timeOut, escapeHtml: true, tapToDismiss: !actions.length });
    const root = toast?.[0];
    if (!root) return null;
    const buttons = actions.map(action => h('button', {
        type: 'button', class: 'menu_button nn-litterbox-toast-action', text: action.label,
        onclick: () => {
            globalThis.toastr.clear(toast, { force: true });
            action.run();
        },
    }));
    let holder = root.querySelector('.toast-message');
    if (!holder) root.append(holder = h('div', { class: 'toast-message' }));
    holder.replaceChildren(h('span', { text: message, 'data-i18n-ignore': '' }), ...(buttons.length ? [h('div', { class: 'nn-litterbox-toast-actions' }, buttons)] : []));
    return toast;
}
