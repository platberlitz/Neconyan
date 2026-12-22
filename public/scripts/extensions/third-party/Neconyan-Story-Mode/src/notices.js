/** Short messages above the dock that wait for the writer: an unconfirmed save, or words brought back. */
import { button, h } from './dom.js';

const ROW_ID = 'sbstory-notices';
const notices = new Map();

function row() {
    const bar = document.getElementById('sbstory-bar');
    if (!bar) return null;
    let node = document.getElementById(ROW_ID);
    if (!node) node = h('div', 'sbstory-notices', undefined, { id: ROW_ID });
    if (node.nextElementSibling !== bar) bar.before(node);
    return node;
}

/** A used button is switched off or gone, which would send someone on a keyboard back to the top of the page. */
function keepFocus(key, control) {
    if (document.activeElement && document.activeElement !== document.body) return;
    const next = control.isConnected ? control : notices.get(key)?.querySelector('button');
    (next ?? document.getElementById('send_textarea'))?.focus();
}

/**
 * @param {string} key One notice per key; showing it again replaces it.
 * @param {{text: string, tone?: 'info'|'warning', actions?: {label: string, primary?: boolean, onClick: () => unknown}[]}} notice
 */
export function showNotice(key, { text, tone = 'info', actions = [] }) {
    const host = row();
    if (!host) return;
    const controls = actions.map(({ label, primary = false, onClick }) => {
        const control = button(label, {
            variant: primary ? 'primary' : 'secondary',
            className: 'sbstory-notice-action',
            onClick: async () => {
                const byKeyboard = control.matches(':focus-visible');
                control.disabled = true;
                try {
                    await onClick();
                } finally {
                    control.disabled = false;
                    if (byKeyboard) keepFocus(key, control);
                }
            },
        });
        return control;
    });
    const node = h('div', 'sbstory-notice', undefined, { role: tone === 'warning' ? 'alert' : 'status', dataset: { sbstoryNotice: key, tone } });
    const actionRow = h('div', 'sbstory-notice-actions');
    actionRow.append(...controls);
    node.append(h('p', 'sbstory-notice-text', text), ...(controls.length ? [actionRow] : []));
    notices.get(key)?.remove();
    notices.set(key, node);
    host.append(node);
}

export function clearNotice(key) {
    notices.get(key)?.remove();
    notices.delete(key);
}

export function clearNotices() {
    for (const key of [...notices.keys()]) clearNotice(key);
    document.getElementById(ROW_ID)?.remove();
}
