import { loadStylesheetAsync } from '../dynamic-styles.js';

export const SCRATCHPAD_STYLESHEET = 'css/neconyan-scratchpad.css?v=20261208-scratchpad-fullscreen-2';
export const SCRATCHPAD_STYLESHEET_ID = 'neconyan-scratchpad-css';

/** Loads Scratchpad's stylesheet idempotently for any entry point that renders Scratchpad-styled UI. */
export function loadScratchpadStylesheet() {
    return loadStylesheetAsync(SCRATCHPAD_STYLESHEET, { id: SCRATCHPAD_STYLESHEET_ID });
}
