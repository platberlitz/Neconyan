let liveTranslate;
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    import('../../i18n.js').then(mod => { liveTranslate = mod.translate; }).catch(() => {});
}

export const translate = (text, key) => liveTranslate?.(text, key) ?? text;
