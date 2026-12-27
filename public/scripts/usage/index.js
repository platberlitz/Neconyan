import { loadStylesheetAsync } from '../dynamic-styles.js';
import { UsageScreen } from './ui.js';

const loadUsageStyles = () => loadStylesheetAsync('css/neconyan-usage.css', { priority: 'high' })
    .catch(error => console.error('[Usage] Styles could not load', error));

let screen = null;

export async function openUsage() {
    if (screen) return screen;
    const opener = document.activeElement;
    screen = (async () => {
        await loadUsageStyles();
        await new UsageScreen().open();
    })();
    try {
        await screen;
    } finally {
        screen = null;
        if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    }
}
