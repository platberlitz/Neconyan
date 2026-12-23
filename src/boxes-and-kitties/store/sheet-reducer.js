import { applySheetEnabled } from '../rules/persona-sheet.js';

// Reducer handler for persona sheets (plan 8.3 and 8.9). A campaign begun
// before sheets never holds sheet.enabled, so it replays exactly as it did;
// the event never runs twice.

export const SHEET_HANDLERS = {
    'sheet.enabled'(state, data) {
        return applySheetEnabled(state, data);
    },
};
