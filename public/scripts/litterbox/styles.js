import { loadStylesheetAsync } from '../dynamic-styles.js';

/** The dialogs still work without it, so a failed load is only noted. */
export const loadLitterboxStyles = () => loadStylesheetAsync('css/neconyan-litterbox.css', { priority: 'high' })
    .catch(error => console.error('[Litterbox] Styles could not load', error));
