import { h } from '../notebooks/dom.js';

/** A toast whose text holds the user's own words, so the run-time localiser leaves it alone. It may carry one button. */
export function litterboxToast(message, { type = 'success', action = null, timeOut = 6000 } = {}) {
    const toast = globalThis.toastr?.[type]?.('', '', { timeOut, extendedTimeOut: timeOut, escapeHtml: true, tapToDismiss: !action });
    const root = toast?.[0];
    if (!root) return null;
    const button = action && h('button', {
        type: 'button', class: 'menu_button nn-litterbox-toast-action', text: action.label,
        onclick: () => {
            globalThis.toastr.clear(toast, { force: true });
            action.run();
        },
    });
    let holder = root.querySelector('.toast-message');
    if (!holder) root.append(holder = h('div', { class: 'toast-message' }));
    holder.replaceChildren(h('span', { text: message, 'data-i18n-ignore': '' }), ...(button ? [button] : []));
    return toast;
}
