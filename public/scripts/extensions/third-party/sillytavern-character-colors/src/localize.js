// localize.js - Neconyan's translations, reached through its context; plain English when there is none.
import { getContext } from './st-api.js';

function hostFunction(name) {
    try {
        const value = getContext?.()?.[name];
        return typeof value === 'function' ? value : null;
    } catch {
        // The host context is not ready yet: keep the English text.
        return null;
    }
}

/** Neconyan's t``: a translated caption with the values in its holes as written. */
export function t(strings, ...values) {
    const hostT = hostFunction('t');
    if (hostT) return hostT(strings, ...values);
    return strings.reduce((text, part, index) => text + part + (index < values.length ? values[index] : ''), '');
}

/** Neconyan's translate(): one whole caption, by its own text or by a scoped key. The options go to Neconyan as they are. */
export function translate(text, key = null, options = undefined) {
    return hostFunction('translate')?.(text, key, options) ?? text;
}

/** A color-vision mode such as 'protanopia', by the name it has in the settings. */
export function viewingModeName(mode) {
    return translate(mode.charAt(0).toUpperCase() + mode.slice(1));
}

/** Marks a toast whose finished sentence holds a name, so the page never translates that name. */
export function keepNames(notice) {
    notice?.find?.('.toast-message').attr('data-i18n-ignore', '');
}
