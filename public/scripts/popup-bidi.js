/**
 * Applies `dir="auto"` to prose blocks inside a popup content container and to the
 * container itself when it holds direct text without layout or block children.
 * Kept self-contained (no top-level references) for AST-sliced tests.
 * @param {object} [contentElement] Popup content container element
 */
export function applyPopupContentBidiDir(contentElement) {
    if (!contentElement || typeof contentElement.querySelectorAll !== 'function') {
        return;
    }

    const proseSelector = 'h1, h2, h3, h4, h5, h6, p';
    const controlSelector = '.menu_button, button, input, select, textarea';
    const allowedDirectElementTag = /^(?:H[1-6]|P|BR|HR|A|B|CODE|EM|I|KBD|MARK|Q|S|SAMP|SMALL|SPAN|STRONG|SUB|SUP|TIME|TT|U|VAR)$/;
    const inlineTextTag = /^(?:A|B|EM|I|MARK|Q|S|SMALL|SPAN|STRONG|SUB|SUP|TIME|U)$/;

    for (const element of contentElement.querySelectorAll(proseSelector)) {
        if (
            element.hasAttribute('dir')
            || element.closest?.('pre, code')
            || element.classList?.contains('flex-container')
            || element.classList?.contains('title_restorable')
            || element.querySelector?.(controlSelector)
        ) {
            continue;
        }
        element.setAttribute('dir', 'auto');
    }

    if (!contentElement.hasAttribute('dir')) {
        const childNodes = Array.from(contentElement.childNodes ?? []);
        const hasLayoutChild = childNodes.some(
            node => node.nodeType === 1 && !allowedDirectElementTag.test(String(node.tagName ?? '').toUpperCase()),
        );
        const hasDirectText = childNodes.some(
            node => (node.nodeType === 3 && String(node.data ?? '').trim().length > 0)
                || (
                    node.nodeType === 1
                    && inlineTextTag.test(String(node.tagName ?? '').toUpperCase())
                    && !node.hasAttribute?.('dir')
                    && String(node.textContent ?? '').trim().length > 0
                ),
        );
        if (!hasLayoutChild && hasDirectText) {
            contentElement.setAttribute('dir', 'auto');
        }
    }
}

/**
 * Applies `dir="auto"` individually to a toast's title and message elements so
 * neighbouring toasts and mixed-script titles/messages stay isolated while `.toast` keeps LTR layout.
 * @param {object} [toastElement] Root `.toast` element
 * @param {object} [options={}] Toastr options carrying optional `titleClass` / `messageClass`
 */
export function applyToastBidiDir(toastElement, options = {}) {
    if (!toastElement || typeof toastElement.querySelectorAll !== 'function') {
        return;
    }

    const toSelector = className => String(className)
        .split(/\s+/)
        .filter(Boolean)
        .map(token => `.${token}`)
        .join('');

    const selectors = [
        toSelector(options?.titleClass || 'toast-title'),
        toSelector(options?.messageClass || 'toast-message'),
    ].filter(Boolean);

    if (!selectors.length) {
        return;
    }

    for (const element of toastElement.querySelectorAll(selectors.join(', '))) {
        if (!element.hasAttribute('dir')) {
            element.setAttribute('dir', 'auto');
        }
    }
}
