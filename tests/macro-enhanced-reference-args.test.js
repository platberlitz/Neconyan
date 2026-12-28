/* global globalThis */
import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import {
    clearCatalog,
    clearCommandDocs,
    recordCommand,
    recordMacro,
} from '../public/scripts/extensions/third-party/MacroEnhanced/src/catalog.js';
import { renderReferenceTab } from '../public/scripts/extensions/third-party/MacroEnhanced/src/help/reference-ui.js';

class FakeNode {
    constructor(tag = 'div') {
        this.tagName = tag.toUpperCase();
        this.children = [];
        this.dataset = {};
        this.attributes = {};
        this.listeners = new Map();
        this.className = '';
        this.id = '';
        this.value = '';
        this.type = '';
        this.hidden = false;
        this.disabled = false;
        this.checked = false;
        this._text = '';
        this.classList = { add: () => {}, remove: () => {}, toggle: () => {} };
    }

    get childElementCount() {
        return this.children.length;
    }

    set innerHTML(value) {
        this.children = [];
        this._text = String(value ?? '');
    }

    set textContent(value) {
        this._text = String(value ?? '');
        this.children = [];
    }

    get textContent() {
        return this._text + this.children.map(child => child.textContent).join('');
    }

    appendChild(child) {
        this.children.push(child);
        child.parentElement = this;
        return child;
    }

    append(...nodes) {
        for (const node of nodes) {
            this.appendChild(node);
        }
    }

    replaceChildren(...nodes) {
        this.children = [];
        this._text = '';
        this.append(...nodes);
    }

    addEventListener(type, listener) {
        if (!this.listeners.has(type)) {
            this.listeners.set(type, []);
        }
        this.listeners.get(type).push(listener);
    }

    dispatch(type) {
        const event = { target: this, preventDefault: () => {}, stopPropagation: () => {} };
        for (const listener of this.listeners.get(type) ?? []) {
            listener(event);
        }
    }

    setAttribute(name, value) {
        this.attributes[name] = String(value);
        if (name === 'id') {
            this.id = String(value);
        }
    }

    removeAttribute(name) {
        delete this.attributes[name];
    }

    getAttribute(name) {
        return this.attributes[name] ?? null;
    }

    focus() {
        globalThis.document.activeElement = this;
    }

    select() {}

    scrollIntoView() {}

    closest() {
        return null;
    }
}

function installDocument() {
    globalThis.document = {
        activeElement: null,
        createElement: tag => new FakeNode(tag),
        createTextNode: text => {
            const node = new FakeNode('#text');
            node._text = String(text);
            return node;
        },
        querySelector: () => null,
    };
}

function installContext(translate = text => text) {
    const context = {
        translate,
        extensionSettings: {},
    };
    globalThis.SillyTavern = { getContext: () => context };
    return context;
}

function findAllByClass(node, className, matches = []) {
    const classes = String(node.className ?? '').split(/\s+/).filter(Boolean);
    if (classes.includes(className)) {
        matches.push(node);
    }
    for (const child of node.children) {
        findAllByClass(child, className, matches);
    }
    return matches;
}

function renderAndExpandAll() {
    const host = new FakeNode();
    const controller = renderReferenceTab(host);
    for (const head of findAllByClass(host, 'me-ref-item-head')) {
        head.dispatch('click');
    }
    return { host, controller };
}

describe('Macro Enhanced reference argument rendering', () => {
    beforeEach(() => {
        clearCatalog();
        clearCommandDocs();
        installDocument();
        installContext();
    });

    afterEach(() => {
        clearCatalog();
        clearCommandDocs();
        delete globalThis.document;
        delete globalThis.SillyTavern;
    });

    test('renders named command args with = and unnamed command args as text with required notes', () => {
        recordCommand({
            name: 'me-eval',
            helpString: 'Evaluate a macro expression.',
            returns: 'string',
            namedArgumentList: [
                {
                    name: 'sandbox',
                    description: 'whether to sandbox',
                    isRequired: false,
                    defaultValue: 'true',
                    enumList: ['true', 'false'],
                },
            ],
            unnamedArgumentList: [
                {
                    description: 'the text to evaluate',
                    isRequired: true,
                },
            ],
        });

        const { host, controller } = renderAndExpandAll();
        try {
            const names = findAllByClass(host, 'me-ref-arg-name').map(node => node.textContent);
            const descs = findAllByClass(host, 'me-ref-arg-desc').map(node => node.textContent);

            expect(names).toEqual(['sandbox=', 'text']);
            expect(descs[0]).toContain('optional');
            expect(descs[0]).toContain('defaults to true');
            expect(descs[0]).toContain('true | false');
            expect(descs[0]).toContain('whether to sandbox');
            expect(descs[1]).toBe('required. the text to evaluate');
        } finally {
            controller.destroy();
        }
    });

    test('renders optional unnamed slash-command argument as text with optional note', () => {
        recordCommand({
            name: 'me-lore',
            helpString: 'Inspect lorebook entries.',
            unnamedArgumentList: [
                {
                    description: 'optional filter query',
                    isRequired: false,
                },
            ],
        });

        const { host, controller } = renderAndExpandAll();
        try {
            const names = findAllByClass(host, 'me-ref-arg-name').map(node => node.textContent);
            const descs = findAllByClass(host, 'me-ref-arg-desc').map(node => node.textContent);

            expect(names).toEqual(['text']);
            expect(descs).toEqual(['optional. optional filter query']);
        } finally {
            controller.destroy();
        }
    });

    test('uses translated text label for unnamed slash-command arguments', () => {
        installContext(text => (text === 'text' ? 'texto' : text));
        recordCommand({
            name: 'me-define',
            helpString: 'Define a macro.',
            unnamedArgumentList: [
                {
                    description: 'macro body',
                    isRequired: true,
                },
            ],
        });

        const { host, controller } = renderAndExpandAll();
        try {
            const names = findAllByClass(host, 'me-ref-arg-name').map(node => node.textContent);
            expect(names).toEqual(['texto']);
        } finally {
            controller.destroy();
        }
    });

    test('falls back to text instead of = when a command argument is marked named with a blank name', () => {
        recordCommand({
            name: 'me-blank',
            helpString: 'Blank named arg guard.',
            namedArgumentList: [
                {
                    name: '   ',
                    description: 'blank name fallback',
                    isRequired: false,
                },
            ],
        });

        const { host, controller } = renderAndExpandAll();
        try {
            const names = findAllByClass(host, 'me-ref-arg-name').map(node => node.textContent);
            const descs = findAllByClass(host, 'me-ref-arg-desc').map(node => node.textContent);

            expect(names).toEqual(['text']);
            expect(descs).toEqual(['optional. blank name fallback']);
        } finally {
            controller.destroy();
        }
    });

    test('renders macro unnamedArgs without = and preserves argNotes formatting', () => {
        recordMacro({
            requested: 'me-sample',
            actual: 'me-sample',
            options: {
                category: 'enhanced-text',
                description: 'Sample macro.',
                unnamedArgs: [
                    {
                        name: 'count',
                        optional: true,
                        type: 'integer',
                        description: 'how many',
                    },
                    {
                        name: '',
                        optional: false,
                        description: 'value to process',
                    },
                ],
            },
        });

        const { host, controller } = renderAndExpandAll();
        try {
            const names = findAllByClass(host, 'me-ref-arg-name').map(node => node.textContent);
            const descs = findAllByClass(host, 'me-ref-arg-desc').map(node => node.textContent);

            expect(names).toEqual(['count', 'text']);
            expect(descs).toEqual([
                'optional · whole number. how many',
                'value to process',
            ]);
        } finally {
            controller.destroy();
        }
    });
});
