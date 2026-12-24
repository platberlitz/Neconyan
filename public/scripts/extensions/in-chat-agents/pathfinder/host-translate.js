/** The page's translator through the host context, so the tools stay free of app imports. */
export function translate(text, key = null) {
    const fn = (globalThis.SillyTavern ?? globalThis.window?.SillyTavern)?.getContext?.()?.translate;
    return typeof fn === 'function' ? fn(text, key) : text;
}
