import { loadStylesheetAsync } from '../dynamic-styles.js';
import { ShareScreen } from './ui.js';

const loadShareStyles = () => loadStylesheetAsync('css/neconyan-share.css', { priority: 'high' })
    .catch(error => console.error('[Share] Styles could not load', error));

let screen = null;

export async function openChatShare() {
    if (screen) return screen;
    const opener = document.activeElement;
    screen = (async () => {
        await loadShareStyles();
        await new ShareScreen().open();
    })();
    try {
        await screen;
    } finally {
        screen = null;
        if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    }
}
