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

/** An element for a name, a value or the person's own text, which the page must not translate. */
export function asWritten(text, tagName = 'span') {
    return element(tagName, { text, attributes: { 'data-i18n-ignore': '' } });
}

/** The parts with a separator between them. Each part stays a node of its own, so the page can translate it. */
export function joined(parts, separator) {
    return parts.flatMap((part, index) => index ? [separator, part] : [part]);
}

/** Whether an entry shows its own title. Without one, the app calls it "Entry" and its number. */
export function hasOwnTitle(entry) {
    return entry?.label !== `Entry ${entry?.uid}`;
}

/** An element with an entry's title, protected when the person wrote it. */
export function entryTitle(entry, tagName = 'span') {
    return hasOwnTitle(entry) ? asWritten(entry.label, tagName) : element(tagName, { text: entry.label });
}

export function replace(node, ...children) {
    node.replaceChildren(...children.filter(Boolean));
    return node;
}

export function field(labelText, control, {
    className = 'sbwil-field',
    hint = '',
} = {}) {
    const wrapper = element('label', { className });
    const label = element('span', {
        className: 'sbwil-field-label',
        text: labelText,
    });
    wrapper.append(label, control);
    if (hint) {
        wrapper.append(element('span', {
            className: 'sbwil-field-hint',
            text: hint,
        }));
    }
    return wrapper;
}

export function statusRegion(text = '') {
    return element('p', {
        className: 'sbwil-status',
        text,
        attributes: {
            role: 'status',
            'aria-live': 'polite',
            'aria-atomic': 'true',
        },
    });
}

/** Only for display: the text is in the reader's language. */
export function errorMessage(error) {
    return shownError(error);
}

export function formatValue(value) {
    if (Array.isArray(value)) {
        return value.map(item => formatValue(item)).join(', ');
    }
    if (value && typeof value === 'object') {
        try {
            return JSON.stringify(value);
        } catch {
            return String(value);
        }
    }
    if (typeof value === 'number' && !Number.isInteger(value)) {
        return value.toFixed(2);
    }
    return String(value ?? '');
}

export function humanize(value) {
    const text = String(value ?? '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[-_]/g, ' ');
    return text ? `${text.charAt(0).toUpperCase()}${text.slice(1)}` : '';
}
