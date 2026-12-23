import { loadStylesheetAsync } from '../dynamic-styles.js';
import { t } from '../i18n.js';
import { button, h } from '../notebooks/dom.js';
import { listLitterbox } from './api.js';
import { timerRow } from './timer-row.js';
import { LitterboxScreen } from './ui.js';
import { formatSize } from './wording.js';

const loadStyles = () => loadStylesheetAsync('css/neconyan-litterbox.css?v=1', { priority: 'high' }).catch(error => console.error('[Litterbox] Styles could not load', error));

let screen = null;

/** Opens the Litterbox once, however often it is asked for. */
export async function openLitterbox() {
    if (screen) return screen;
    const opener = document.activeElement;
    screen = (async () => {
        await loadStyles();
        await new LitterboxScreen().open();
    })();
    try { await screen; } finally {
        screen = null;
        if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    }
}

/** The drawer in Settings: the timer, the size and the way in. */
export async function fillLitterboxDrawer(host) {
    if (!host.firstChild) {
        await loadStyles();
        const size = h('p', { class: 'nn-litterbox-size', 'data-i18n-ignore': '' });
        host.append(h('div', { class: 'nn-litterbox-drawer' },
            h('p', { text: t`Things you delete wait here. Restore one, or it is deleted for good when its time is up.` }),
            timerRow().element, size, button(t`Open Litterbox`, () => void openLitterbox(), { icon: 'fa-trash-can', className: 'notes-primary' })));
    }
    const list = await listLitterbox({ limit: 1 });
    host.querySelector('.nn-litterbox-size').textContent = list.enabled ? t`The Litterbox is using ${formatSize(list.bytes)}.`
        : t`The Litterbox is switched off on this server, so deletes are permanent. Items already here can still be restored.`;
}
