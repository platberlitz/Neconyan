/**
 * Small DOM helpers with no imports, so they stay usable from every module and
 * from the browser fixture tests.
 */

const host = name => {
    const value = globalThis.SillyTavern?.getContext?.()?.[name];
    return typeof value === 'function' ? value : null;
};

/** A caption in the reader's language; plain English without the host. */
export const translate = (text, key = null) => host('translate')?.(text, key) ?? text;

/** An error's text for the reader. The error itself stays English for the console. */
export const shownError = error => host('shownError')?.(error) || String(error?.message || error || 'Unknown error');

const MODE_REASON = /^This test case pins (?:Chat|Text) Completion presets, but /;

/** An error or a reason on a line of its own. The one about the generation mode holds no name, so the page translates it with its two modes. */
export function shownReason(error) {
    const message = String(error?.message ?? error ?? '');
    return MODE_REASON.test(message) ? message : shownError(error);
}

/** A sentence in the reader's language with its values, such as names, put in as written. */
export const hostT = (strings, ...values) => host('t')?.(strings, ...values)
    ?? strings.reduce((text, part, index) => text + part + (index < values.length ? values[index] : ''), '');

export function element(tagName, {
    className = '',
    id = '',
    text = null,
    attributes = {},
} = {}) {
    const node = document.createElement(tagName);
    if (className) {
        node.className = className;
    }
    if (id) {
        node.id = id;
    }
    if (text !== null) {
        node.textContent = String(text);
    }
    for (const [name, value] of Object.entries(attributes)) {
        if (value !== null && value !== undefined) {
            node.setAttribute(name, String(value));
        }
    }
    return node;
}

/** Text the page must not translate: something a person named or wrote, or a line that is already in the reader's language. */
export function written(text, options = {}) {
    return element('span', { ...options, text, attributes: { ...options.attributes, 'data-i18n-ignore': '' } });
}

/** The pieces of one line, each a node of its own so the page finds its caption, with a separator between them. */
export function joined(pieces, separator = ' ') {
    return pieces.flatMap((piece, index) => (index ? [separator, piece] : [piece]));
}

/** The reader's language code; English without the host. */
export const readerLocale = () => host('getCurrentLocale')?.() ?? 'en';

export function replace(node, ...children) {
    node.replaceChildren(...children.filter(Boolean));
    return node;
}

export function button(label, onActivate, {
    className = 'menu_button sbpl-button',
    title = '',
    id = '',
} = {}) {
    const node = element('button', {
        className,
        id,
        text: label,
        attributes: {
            type: 'button',
            ...(title ? { title } : {}),
        },
    });
    if (typeof onActivate === 'function') {
        node.addEventListener('click', onActivate);
    }
    return node;
}

export function field(labelText, control, {
    className = 'sbpl-field',
    hint = '',
} = {}) {
    const wrapper = element('label', { className });
    wrapper.append(
        element('span', { className: 'sbpl-field-label', text: labelText }),
        control,
    );
    if (hint) {
        wrapper.append(element('span', { className: 'sbpl-field-hint', text: hint }));
    }
    return wrapper;
}

let promptFieldCount = 0;

/**
 * A text area wired into Neconyan's own editing helpers: macro suggestions
 * while typing and the large editor button the rest of the app uses.
 * @returns {{wrapper: HTMLElement, textarea: HTMLTextAreaElement}}
 */
export function promptField(labelText, {
    rows = 4,
    hint = '',
    macros = true,
    className = 'sbpl-field sbpl-prompt-field',
} = {}) {
    promptFieldCount += 1;
    const id = `sbpl-prompt-${promptFieldCount}`;
    const textarea = element('textarea', {
        className: 'text_pole sbpl-textarea',
        id,
        attributes: {
            rows: String(rows),
            ...(macros ? { 'data-macros': 'true', 'data-macros-autocomplete': 'always' } : {}),
        },
    });
    const label = element('label', { className: 'sbpl-field-label', attributes: { for: id } });
    label.textContent = labelText;
    const head = element('div', { className: 'sbpl-prompt-head' });
    const maximize = element('div', {
        className: 'editor_maximize sbpl-maximize',
        attributes: {
            'data-for': id,
            title: 'Open in a large editor',
            role: 'button',
            tabindex: '0',
            'aria-label': `Open ${labelText} in a large editor`,
        },
    });
    maximize.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            maximize.click();
        }
    });
    head.append(label, maximize);
    const wrapper = element('div', { className });
    wrapper.append(head, textarea);
    if (hint) {
        wrapper.append(element('span', { className: 'sbpl-field-hint', text: hint }));
    }
    return { wrapper, textarea };
}

/**
 * A destructive button that asks to be pressed twice. The first press arms it
 * and renames it; the second press within a few seconds runs the action. No
 * dialog, so it works the same with a keyboard, a screen reader, and touch.
 */
export function confirmButton(label, onConfirm, {
    className = 'menu_button sbpl-button',
    title = '',
    confirmLabel = 'Press again to confirm',
} = {}) {
    let armed = false;
    let timer = null;
    const node = button(label, async () => {
        if (node.disabled) {
            return;
        }
        if (armed) {
            armed = false;
            clearTimeout(timer);
            timer = null;
            node.textContent = label;
            node.disabled = true;
            try {
                await onConfirm();
            } catch (error) {
                node.textContent = hostT`Delete failed: ${errorMessage(error)}`;
            } finally {
                node.disabled = false;
            }
            return;
        }
        armed = true;
        node.textContent = confirmLabel;
        timer = setTimeout(() => {
            armed = false;
            timer = null;
            if (node.isConnected) {
                node.textContent = label;
            }
        }, 5000);
    }, { className, title });
    return node;
}

export function statusRegion(text = '') {
    return element('p', {
        className: 'sbpl-status',
        text,
        attributes: {
            role: 'status',
            'aria-live': 'polite',
            'aria-atomic': 'true',
        },
    });
}

export function emptyState(title, body) {
    const wrapper = element('div', { className: 'sbpl-empty' });
    wrapper.append(
        element('p', { className: 'sbpl-empty-title', text: title }),
        element('p', { className: 'sbpl-empty-body', text: body }),
    );
    return wrapper;
}

/** Only for display: the text is in the reader's language. */
export function errorMessage(error) {
    return shownError(error);
}

/**
 * One saved check result, for a span marked data-i18n-ignore. The server built the English message, so the app's
 * section label is found in it and translated; a searched text, a lorebook entry and a number stay as written.
 * @param {{message?: string}} result
 * @param {string[]} labels Object.values(SECTION_LABEL)
 */
export function checkMessage(result, labels) {
    const message = String(result?.message ?? '');
    const found = /^"([^"]*)" (?:is (?:not )?in the prompt|appears (?:once|\d+ times)|uses )/.exec(message)
        ?? / in "([^"]*)"(?:\.|, but it does(?: not)?\.)$/.exec(message);
    if (!found || !labels.includes(found[1])) return shownError(message);
    const at = found.index + found[0].indexOf(`"${found[1]}"`) + 1;
    return shownError(message.slice(0, at) + translate(found[1]) + message.slice(at + found[1].length));
}

export function formatTokens(value) {
    const number = Number(value);
    return Number.isFinite(number) ? number.toLocaleString() : '0';
}
