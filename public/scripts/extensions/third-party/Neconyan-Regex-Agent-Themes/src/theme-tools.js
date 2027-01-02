/**
 * Loads the parts that build, check and preview themed cards. They are most of this
 * extension's size, and nothing needs them while every tracker keeps its original style
 * and the drawer stays closed.
 */

import { STOCK_THEME } from './constants.js';

let loading = null;

export function loadThemeTools() {
    loading ??= Promise.all([import('./apply.js'), import('./preview.js')])
        .then(([apply, preview]) => ({ ...apply, ...preview }))
        .catch((error) => {
            loading = null;
            throw error;
        });
    return loading;
}

/** True when a tracker has, had or should get a theme, so the saved cards need checking. */
export function themesInUse(settings) {
    return settings.theme !== STOCK_THEME
        || Object.values(settings.overrides ?? {}).some(slug => slug !== STOCK_THEME)
        || Object.keys(settings.applied ?? {}).length > 0;
}
