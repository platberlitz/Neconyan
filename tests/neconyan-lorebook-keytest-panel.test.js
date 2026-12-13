/* global globalThis */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

const DICTIONARY = {
    Default: 'Standard',
    Settings: 'Einstellungen',
    'Test keys': 'Schlüssel testen',
    'Test keys against a sample text': 'Schlüssel anhand eines Beispieltexts testen',
    'Sample text': 'Beispieltext',
    'Enter sample text...': 'Beispieltext eingeben...',
    'Highlighted matches': 'Hervorgehobene Treffer',
    Primary: 'Primär',
    'Secondary · ${0}': 'Sekundär · ${0}',
    'AND ANY': 'UND EINES',
    Matches: 'Treffer',
    'No match': 'Kein Treffer',
    'Would be inserted into the context for this sample.': 'Würde für dieses Beispiel in den Kontext eingefügt werden.',
    'Showing the first ${0} matches.': 'Erste ${0} Treffer werden angezeigt.',
};

const SCOPED = {
    'scoped.lorebook_keytest.broken_keys': 'Fehlerhafte Regex-Schlüssel: ${0}',
    'scoped.lorebook_keytest.invalid_regex': '${0} - ungültiger regulärer Ausdruck, als Klartext behandelt',
    'scoped.lorebook_keytest.blocks': '(blockiert Aktivierung)',
};

function translateMock(text, key = null) {
    const lookupKey = key || text;
    if (lookupKey?.startsWith('scoped.')) return SCOPED[lookupKey] ?? text;
    return DICTIONARY[lookupKey] ?? text;
}

function tMock(strings, ...values) {
    const pattern = strings.reduce((acc, part, index) => acc + part + (values[index] !== undefined ? `\${${index}}` : ''), '');
    return translateMock(pattern).replace(/\$\{(\d+)\}/g, (_, index) => values[index]);
}

jest.unstable_mockModule('../public/scripts/i18n.js', () => ({
    t: tMock,
    translate: translateMock,
    getCurrentLocale: () => 'de-de',
}));

jest.unstable_mockModule('../public/scripts/utils.js', () => ({
    debounce: fn => fn,
}));

const { createKeyTestSection } = await import('../public/scripts/neconyan-lorebook-keytest-panel.js');
const { localizeControls } = await import('../public/scripts/ui-localization.js');

const NODE_TYPE = { ELEMENT_NODE: 1, TEXT_NODE: 3, COMMENT_NODE: 8 };
const NODE_FILTER = {
    SHOW_ELEMENT: 1,
    SHOW_TEXT: 4,
    SHOW_COMMENT: 128,
    FILTER_ACCEPT: 1,
    FILTER_REJECT: 2,
    FILTER_SKIP: 3,
};

function splitSelectorList(selector) {
    return selector.split(',').map(part => part.trim()).filter(Boolean);
}

function matchesSimpleSelector(element, compound) {
    if (compound === '*') return true;
    let rest = compound;
    const tagMatch = rest.match(/^[a-zA-Z][a-zA-Z0-9-]*/);
    if (tagMatch) {
        if (element.tagName !== tagMatch[0].toUpperCase()) return false;
        rest = rest.slice(tagMatch[0].length);
    }
    const tokenPattern = /#([a-zA-Z0-9_-]+)|\.([a-zA-Z0-9_-]+)|\[([^\]=]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/g;
    let consumed = 0;
    for (const match of rest.matchAll(tokenPattern)) {
        if (match.index !== consumed) return false;
        consumed = match.index + match[0].length;
        if (match[1]) {
            if (element.getAttribute('id') !== match[1]) return false;
        } else if (match[2]) {
            const classes = (element.getAttribute('class') || '').split(/\s+/).filter(Boolean);
            if (!classes.includes(match[2])) return false;
        } else if (match[3]) {
            if (!element.hasAttribute(match[3])) return false;
            const expected = match[4] ?? match[5] ?? match[6];
            if (expected !== undefined && element.getAttribute(match[3]) !== expected) return false;
        }
    }
    return consumed === rest.length;
}

function matchesSingleSelector(element, selector) {
    const parts = selector.trim().split(/\s+/);
    if (!matchesSimpleSelector(element, parts[parts.length - 1])) return false;
    let current = element.parentElement;
    for (let index = parts.length - 2; index >= 0; index--) {
        while (current && !matchesSimpleSelector(current, parts[index])) {
            current = current.parentElement;
        }
        if (!current) return false;
        current = current.parentElement;
    }
    return true;
}

class FakeNode {
    constructor(nodeType, ownerDocument) {
        this.nodeType = nodeType;
        this.ownerDocument = ownerDocument;
        this.parentNode = null;
    }

    get parentElement() {
        return this.parentNode?.nodeType === NODE_TYPE.ELEMENT_NODE ? this.parentNode : null;
    }

    get previousSibling() {
        if (!this.parentNode) return null;
        const index = this.parentNode.childNodes.indexOf(this);
        return index > 0 ? this.parentNode.childNodes[index - 1] : null;
    }

    remove() {
        if (!this.parentNode) return;
        const index = this.parentNode.childNodes.indexOf(this);
        if (index !== -1) this.parentNode.childNodes.splice(index, 1);
        this.parentNode = null;
    }
}

class FakeText extends FakeNode {
    constructor(data, ownerDocument) {
        super(NODE_TYPE.TEXT_NODE, ownerDocument);
        this._data = String(data);
    }

    get data() {
        return this._data;
    }

    set data(value) {
        this._data = String(value);
    }

    get textContent() {
        return this._data;
    }

    set textContent(value) {
        this._data = String(value);
    }
}

class FakeComment extends FakeNode {
    constructor(data, ownerDocument) {
        super(NODE_TYPE.COMMENT_NODE, ownerDocument);
        this.data = String(data);
    }
}

class FakeElement extends FakeNode {
    constructor(tagName, ownerDocument) {
        super(NODE_TYPE.ELEMENT_NODE, ownerDocument);
        this.tagName = tagName.toUpperCase();
        this.childNodes = [];
        this.attributes = new Map();
        this.listeners = new Map();
        this.dataset = {};
        this.hidden = false;
        this.open = false;
        this.value = '';
        this.rows = 0;
        this.maxLength = 0;
    }

    get firstChild() {
        return this.childNodes[0] ?? null;
    }

    get className() {
        return this.getAttribute('class') ?? '';
    }

    set className(value) {
        this.setAttribute('class', value);
    }

    get title() {
        return this.getAttribute('title') ?? '';
    }

    set title(value) {
        this.setAttribute('title', value);
    }

    get placeholder() {
        return this.getAttribute('placeholder') ?? '';
    }

    set placeholder(value) {
        this.setAttribute('placeholder', value);
    }

    get textContent() {
        return this.childNodes.map(child => child.textContent ?? '').join('');
    }

    set textContent(value) {
        for (const child of this.childNodes) child.parentNode = null;
        const text = value === null || value === undefined ? '' : String(value);
        this.childNodes = text ? [this.ownerDocument.createTextNode(text)] : [];
        for (const child of this.childNodes) child.parentNode = this;
    }

    getAttribute(name) {
        return this.attributes.has(name) ? this.attributes.get(name) : null;
    }

    hasAttribute(name) {
        return this.attributes.has(name);
    }

    setAttribute(name, value) {
        this.attributes.set(name, String(value));
    }

    removeAttribute(name) {
        this.attributes.delete(name);
    }

    append(...items) {
        for (const item of items) {
            const node = typeof item === 'string' ? this.ownerDocument.createTextNode(item) : item;
            node.remove();
            node.parentNode = this;
            this.childNodes.push(node);
        }
    }

    replaceChildren(...items) {
        for (const child of this.childNodes) child.parentNode = null;
        this.childNodes = [];
        this.append(...items);
    }

    matches(selector) {
        return splitSelectorList(selector).some(item => matchesSingleSelector(this, item));
    }

    closest(selector) {
        let current = this;
        while (current) {
            if (current.matches(selector)) return current;
            current = current.parentElement;
        }
        return null;
    }

    querySelectorAll(selector) {
        const results = [];
        const visit = parent => {
            for (const child of parent.childNodes) {
                if (child.nodeType !== NODE_TYPE.ELEMENT_NODE) continue;
                if (child.matches(selector)) results.push(child);
                visit(child);
            }
        };
        visit(this);
        return results;
    }

    querySelector(selector) {
        return this.querySelectorAll(selector)[0] ?? null;
    }

    addEventListener(type, listener) {
        const list = this.listeners.get(type) ?? [];
        list.push(listener);
        this.listeners.set(type, list);
    }

    dispatchEvent(event) {
        const payload = { target: this, stopPropagation: () => {}, ...event };
        for (const listener of this.listeners.get(payload.type) ?? []) {
            listener.call(this, payload);
        }
    }
}

class FakeDocument {
    createElement(tagName) {
        return new FakeElement(tagName, this);
    }

    createTextNode(data) {
        return new FakeText(data, this);
    }

    createComment(data) {
        return new FakeComment(data, this);
    }

    createTreeWalker(root, whatToShow, filter) {
        const nodes = [];
        const walk = parent => {
            for (const child of parent.childNodes ?? []) {
                const wantsNode = (child.nodeType === NODE_TYPE.ELEMENT_NODE && (whatToShow & NODE_FILTER.SHOW_ELEMENT))
                    || (child.nodeType === NODE_TYPE.TEXT_NODE && (whatToShow & NODE_FILTER.SHOW_TEXT))
                    || (child.nodeType === NODE_TYPE.COMMENT_NODE && (whatToShow & NODE_FILTER.SHOW_COMMENT));
                if (!wantsNode) {
                    walk(child);
                    continue;
                }
                const decision = filter?.acceptNode ? filter.acceptNode(child) : NODE_FILTER.FILTER_ACCEPT;
                if (decision === NODE_FILTER.FILTER_REJECT) continue;
                if (decision === NODE_FILTER.FILTER_ACCEPT) nodes.push(child);
                walk(child);
            }
        };
        walk(root);
        let cursor = 0;
        return {
            nextNode: () => (cursor < nodes.length ? nodes[cursor++] : null),
        };
    }
}

async function renderSample(entry, sampleText) {
    const section = createKeyTestSection(
        () => entry,
        () => ({ caseSensitive: false, matchWholeWords: false }),
    );
    await Promise.resolve();
    section.open = true;
    section.dispatchEvent({ type: 'toggle' });
    const sample = section.querySelector('textarea');
    sample.value = sampleText;
    sample.dispatchEvent({ type: 'input' });
    localizeControls(section, DICTIONARY);
    return section;
}

describe('neconyan-lorebook-keytest-panel localization protection', () => {
    let savedGlobals;

    beforeEach(() => {
        savedGlobals = {
            document: globalThis.document,
            Node: globalThis.Node,
            NodeFilter: globalThis.NodeFilter,
        };
        globalThis.Node = NODE_TYPE;
        globalThis.NodeFilter = NODE_FILTER;
        globalThis.document = new FakeDocument();
    });

    afterEach(() => {
        globalThis.document = savedGlobals.document;
        globalThis.Node = savedGlobals.Node;
        globalThis.NodeFilter = savedGlobals.NodeFilter;
    });

    test('protects excerpt and mark while keeping UI chrome and preview aria-label translatable', async () => {
        const section = await renderSample(
            { key: ['Default'], keysecondary: [], selective: false, constant: false, disable: false },
            'Default',
        );

        const summary = section.querySelector('summary');
        const warning = summary.querySelector('.neco-lore-keytest-warning');
        const label = section.querySelector('label');
        const sample = section.querySelector('textarea');
        const preview = section.querySelector('.neco-lore-keytest-preview');
        const excerpt = section.querySelector('q.neco-lore-keytest-excerpt');

        expect(excerpt.hasAttribute('data-i18n-ignore')).toBe(true);
        expect(excerpt.textContent).toBe('Default');
        expect(preview.querySelector('mark').textContent).toBe('Default');
        expect(section.querySelector('code').textContent).toBe('Default');

        expect(warning.hidden).toBe(true);
        expect(summary.firstChild.data).toBe('Schlüssel testen');
        expect(summary.title).toBe('Schlüssel anhand eines Beispieltexts testen');
        expect(label.firstChild.data).toBe('Beispieltext');
        expect(sample.placeholder).toBe('Beispieltext eingeben...');
        expect(section.querySelector('.neco-lore-chip').textContent).toBe('Primär');
        expect(preview.getAttribute('aria-label')).toBe('Hervorgehobene Treffer');
    });

    test('protects unmatched bare text nodes alongside matched primary and secondary marks', async () => {
        const section = await renderSample(
            { key: ['alpha', 'Settings'], keysecondary: ['beta'], selective: true, selectiveLogic: 0, constant: false, disable: false },
            'alpha Default Settings beta',
        );

        const preview = section.querySelector('.neco-lore-keytest-preview');
        const chips = section.querySelectorAll('.neco-lore-chip').map(chip => chip.textContent);

        expect(preview.textContent).toBe('alpha Default Settings beta');
        expect(preview.querySelectorAll('mark.neco-lore-mark-primary').map(mark => mark.textContent)).toEqual(['alpha', 'Settings']);
        expect(preview.querySelector('mark.neco-lore-mark-secondary').textContent).toBe('beta');
        expect(preview.getAttribute('aria-label')).toBe('Hervorgehobene Treffer');
        expect(chips).toContain('Sekundär · UND EINES');
    });

    test('protects an unmatched single-word sample inside the preview span', async () => {
        const section = await renderSample(
            { key: ['alpha'], keysecondary: [], selective: false, constant: false, disable: false },
            'Default',
        );

        const preview = section.querySelector('.neco-lore-keytest-preview');
        const wrapper = preview.querySelector('span[data-i18n-ignore]');

        expect(section.querySelectorAll('q')).toHaveLength(0);
        expect(wrapper).not.toBeNull();
        expect(preview.textContent).toBe('Default');
        expect(preview.getAttribute('aria-label')).toBe('Hervorgehobene Treffer');
    });
});
