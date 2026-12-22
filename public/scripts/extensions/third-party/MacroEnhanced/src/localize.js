// Neconyan's translations, reached through its context. Files the server loads never import this one.
const host = name => {
    const value = globalThis.SillyTavern?.getContext?.()?.[name];
    return typeof value === 'function' ? value : null;
};

/** A caption in the reader's language; plain English without the host. */
export const translate = (text, key = null) => host('translate')?.(text, key) ?? text;

/** An error's text for the reader. The error itself stays English for the console. */
export const shownError = error => host('shownError')?.(error) || String(error?.message || error || 'Unknown error');

/** A sentence in the reader's language with its values, such as names, put in as written. */
export const hostT = (strings, ...values) => host('t')?.(strings, ...values)
    ?? strings.reduce((text, part, index) => text + part + (index < values.length ? values[index] : ''), '');
