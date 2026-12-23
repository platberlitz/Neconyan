import { loadStylesheetAsync } from '../dynamic-styles.js';

export const SCRATCHPAD_STYLESHEET = 'css/neconyan-scratchpad.css';
export const SCRATCHPAD_STYLESHEET_ID = 'neconyan-scratchpad-css';

/** Loads Scratchpad's stylesheet idempotently for any entry point that renders Scratchpad-styled UI. */
export function loadScratchpadStylesheet() {
    return loadStylesheetAsync(SCRATCHPAD_STYLESHEET, { id: SCRATCHPAD_STYLESHEET_ID });
}
