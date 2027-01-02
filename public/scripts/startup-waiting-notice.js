import { t } from './i18n.js';
import { cancelHeldReply, onStartupWaiting, sendHeldNow } from './startup-gate.js';

// Most waits are over before this, and a notice that only flashes by helps nobody.
const SHOW_AFTER_MS = 400;

let timer;
let toast = null;

function hide() {
    clearTimeout(timer);
    if (toast) globalThis.toastr?.clear?.(toast, { force: true });
    toast = null;
}

function addButton(className, label, action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.textContent = label;
    button.addEventListener('click', event => {
        event.stopPropagation();
        action();
    });
    toast?.find?.('.toast-message').append(button);
}

function show({ send, reply, started, names }) {
    const late = (send || reply) && started;
    const list = names.join(', ') || t`an extension`;
    let message = t`This opens as soon as your extensions have started.`;
    if (late && reply) message = t`Still loading: ${list}. The reply starts when that has finished, and your chat stays as it is until then. You can also start it now without it.`;
    else if (reply) message = t`The reply starts as soon as your extensions have started.`;
    else if (late) message = t`Still loading: ${list}. Your message is kept and will be sent when that has finished. You can also send it now without it.`;
    else if (send) message = t`Your message is kept. It will be sent as soon as your extensions have started.`;
    toast = globalThis.toastr?.info?.(message, '', { escapeHtml: true, timeOut: 0, extendedTimeOut: 0, tapToDismiss: false }) ?? null;
    if (!late) return;
    addButton('menu_button menu_button_primary', reply ? t`Start anyway` : t`Send anyway`, sendHeldNow);
    if (reply) addButton('menu_button', t`Cancel`, cancelHeldReply);
}

/** Tells a person that their tap or message was received while extensions are still loading. */
export function initStartupWaitingNotice() {
    onStartupWaiting(waiting => {
        hide();
        if (waiting) timer = setTimeout(show, waiting.started ? 0 : SHOW_AFTER_MS, waiting);
    });
}
