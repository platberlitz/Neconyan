import { t } from './i18n.js';
import { onStartupWaiting, sendHeldNow } from './startup-gate.js';

// Most waits are over before this, and a notice that only flashes by helps nobody.
const SHOW_AFTER_MS = 400;

let timer;
let toast = null;

function hide() {
    clearTimeout(timer);
    if (toast) globalThis.toastr?.clear?.(toast, { force: true });
    toast = null;
}

function show({ send, started, names }) {
    const late = send && started;
    const list = names.join(', ') || t`an extension`;
    let message = t`This opens as soon as your extensions have started.`;
    if (late) message = t`Still loading: ${list}. Your message is kept and will be sent when that has finished. You can also send it now without it.`;
    else if (send) message = t`Your message is kept. It will be sent as soon as your extensions have started.`;
    toast = globalThis.toastr?.info?.(message, '', { escapeHtml: true, timeOut: 0, extendedTimeOut: 0, tapToDismiss: false }) ?? null;
    if (!late) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'menu_button menu_button_primary';
    button.textContent = t`Send anyway`;
    button.addEventListener('click', event => {
        event.stopPropagation();
        sendHeldNow();
    });
    toast?.find?.('.toast-message').append(button);
}

/** Tells a person that their tap or message was received while extensions are still loading. */
export function initStartupWaitingNotice() {
    onStartupWaiting(waiting => {
        hide();
        if (waiting) timer = setTimeout(show, waiting.started ? 0 : SHOW_AFTER_MS, waiting);
    });
}
