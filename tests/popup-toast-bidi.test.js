import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { parse } from 'acorn';
import { applyPopupContentBidiDir, applyToastBidiDir } from '../public/scripts/popup-bidi.js';

const readRepoFile = relativePath => readFileSync(new URL(relativePath, import.meta.url), 'utf8');

/**
 * Minimal DOM shim for testing bidi `dir` helpers under Jest's `node` environment.
 */
function createDomShim() {
    class MiniClassList {
        constructor(element) {
            this._element = element;
            this._set = new Set();
        }
        add(...names) {
            for (const name of names) {
                if (name) {
                    this._set.add(name);
                }
            }
            this._sync();
        }
        contains(name) {
            return this._set.has(name);
        }
        _replaceFromString(value) {
            this._set = new Set(String(value).split(/\s+/).filter(Boolean));
        }
        _sync() {
            this._element.attributes.set('class', Array.from(this._set).join(' '));
        }
    }

    class MiniTextNode {
        constructor(data) {
            this.nodeType = 3;
            this.data = String(data ?? '');
            this.parentNode = null;
        }
        get textContent() {
            return this.data;
        }
    }

    function matchesSimpleSelector(element, selector) {
        const trimmed = selector.trim();
        if (!trimmed) {
            return false;
        }
        const classMatches = [...trimmed.matchAll(/\.([A-Za-z0-9_-]+)/g)].map(match => match[1]);
        const tagPart = trimmed.replace(/\.[A-Za-z0-9_-]+/g, '').trim();
        if (tagPart && element.tagName.toLowerCase() !== tagPart.toLowerCase()) {
            return false;
        }
        return classMatches.every(name => element.classList.contains(name));
    }

    function matchesSelectorList(element, selectorList) {
        return String(selectorList)
            .split(',')
            .some(part => matchesSimpleSelector(element, part));
    }

    class MiniElement {
        constructor(tagName) {
            this.nodeType = 1;
            this.tagName = String(tagName).toUpperCase();
            this.childNodes = [];
            this.parentNode = null;
            this.attributes = new Map();
            this.classList = new MiniClassList(this);
        }

        get textContent() {
            return this.childNodes.map(child => child.textContent).join('');
        }

        hasAttribute(name) {
            return this.attributes.has(name);
        }

        getAttribute(name) {
            return this.attributes.get(name) ?? null;
        }

        setAttribute(name, value) {
            const stringValue = String(value);
            this.attributes.set(name, stringValue);
            if (name === 'class') {
                this.classList._replaceFromString(stringValue);
            }
        }

        append(...nodes) {
            for (const node of nodes) {
                const child = typeof node === 'string' ? new MiniTextNode(node) : node;
                child.parentNode = this;
                this.childNodes.push(child);
            }
        }

        closest(selectorList) {
            let current = this;
            while (current) {
                if (current.nodeType === 1 && matchesSelectorList(current, selectorList)) {
                    return current;
                }
                current = current.parentNode;
            }
            return null;
        }

        querySelector(selectorList) {
            return this.querySelectorAll(selectorList)[0] ?? null;
        }

        querySelectorAll(selectorList) {
            const results = [];
            const visit = node => {
                for (const child of node.childNodes) {
                    if (child.nodeType === 1) {
                        if (matchesSelectorList(child, selectorList)) {
                            results.push(child);
                        }
                        visit(child);
                    }
                }
            };
            visit(this);
            return results;
        }
    }

    const h = (tagName, attrs = {}, ...children) => {
        const element = new MiniElement(tagName);
        for (const [key, value] of Object.entries(attrs)) {
            element.setAttribute(key, value);
        }
        element.append(...children);
        return element;
    };

    const text = value => new MiniTextNode(value);

    return { h, text };
}

function collectAstNodeTypes(node, types = []) {
    if (!node || typeof node !== 'object') {
        return types;
    }
    if (typeof node.type === 'string') {
        types.push(node.type);
    }
    for (const value of Object.values(node)) {
        if (Array.isArray(value)) {
            for (const item of value) {
                collectAstNodeTypes(item, types);
            }
        } else if (value && typeof value.type === 'string') {
            collectAstNodeTypes(value, types);
        }
    }
    return types;
}

describe('popup-bidi helper and wiring', () => {
    test('public/scripts/popup-bidi.js has zero import declarations or expressions', () => {
        const source = readRepoFile('../public/scripts/popup-bidi.js');
        const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
        const types = collectAstNodeTypes(ast);
        expect(types).not.toContain('ImportDeclaration');
        expect(types).not.toContain('ImportExpression');
    });

    test('applyPopupContentBidiDir sets dir="auto" on plain text confirm popup content', () => {
        const { h } = createDomShim();
        const content = h('div', { class: 'popup-content' }, 'حذف رسالتك المباشرة مع Nova؟ لا يمكن التراجع عن هذا الإجراء.');

        applyPopupContentBidiDir(content);

        expect(content.getAttribute('dir')).toBe('auto');
    });

    test('applyPopupContentBidiDir sets dir="auto" on both heading and root for header + plain text', () => {
        const { h } = createDomShim();
        const heading = h('h3', {}, 'Nova');
        const content = h('div', { class: 'popup-content' }, heading, '\nحذف رسالتك المباشرة مع Nova؟');

        applyPopupContentBidiDir(content);

        expect(heading.getAttribute('dir')).toBe('auto');
        expect(content.getAttribute('dir')).toBe('auto');
    });

    test('applyPopupContentBidiDir sets dir="auto" on headings and paragraphs without setting it on root', () => {
        const { h } = createDomShim();
        const heading = h('h3', {}, 'عنوان');
        const p1 = h('p', {}, 'الفقرة الأولى مع Nova.');
        const p2 = h('p', {}, 'English second paragraph.');
        const content = h('div', { class: 'popup-content' }, heading, p1, p2);

        applyPopupContentBidiDir(content);

        expect(heading.getAttribute('dir')).toBe('auto');
        expect(p1.getAttribute('dir')).toBe('auto');
        expect(p2.getAttribute('dir')).toBe('auto');
        expect(content.hasAttribute('dir')).toBe(false);
    });

    test('applyPopupContentBidiDir sets dir="auto" on root when direct inline phrasing children have no layout children', () => {
        const { h } = createDomShim();
        const boldOnly = h('div', { class: 'popup-content' }, h('b', {}, 'رسالة مع Nova.'));
        const headingAndSmall = h('div', { class: 'popup-content' }, h('h3', {}, 'Nova'), h('small', {}, 'ملاحظة قصيرة'));

        applyPopupContentBidiDir(boldOnly);
        applyPopupContentBidiDir(headingAndSmall);

        expect(boldOnly.getAttribute('dir')).toBe('auto');
        expect(headingAndSmall.getAttribute('dir')).toBe('auto');
    });

    test('applyPopupContentBidiDir isolates widget containers while updating nested prose blocks', () => {
        const { h } = createDomShim();
        const heading = h('h2', {}, 'ما الجديد');
        const paragraph = h('p', {}, 'English highlight.');
        const section = h('section', {}, heading, h('div', { class: 'row' }, 'Row'), paragraph);
        const content = h('div', { class: 'popup-content' }, section);

        applyPopupContentBidiDir(content);

        expect(heading.getAttribute('dir')).toBe('auto');
        expect(paragraph.getAttribute('dir')).toBe('auto');
        expect(section.hasAttribute('dir')).toBe(false);
        expect(content.hasAttribute('dir')).toBe(false);
    });

    test('applyPopupContentBidiDir does not leak onto mixed span + div widget modals', () => {
        const { h } = createDomShim();
        const content = h(
            'div',
            { class: 'popup-content' },
            h('div', {}, 'واجهة برمجة التطبيقات'),
            h('span', { class: 'tokenItemizingSubclass' }, 'ملاحظة'),
            h('div', { class: 'flex-container' }, 'Breakdown'),
        );

        applyPopupContentBidiDir(content);

        expect(content.hasAttribute('dir')).toBe(false);
    });

    test('applyPopupContentBidiDir skips flex-toolbar and control-bearing headings', () => {
        const { h } = createDomShim();
        const flexHeading = h('h3', { class: 'flex-container' }, h('span', {}, 'عنوان'));
        const restorableHeading = h('h3', { class: 'title_restorable' }, 'عنوان');
        const buttonHeading = h('h3', {}, 'Title ', h('button', {}, 'x'));
        const menuButtonHeading = h('h3', {}, 'Title ', h('div', { class: 'menu_button' }, 'x'));
        const content = h('div', { class: 'popup-content' }, flexHeading, restorableHeading, buttonHeading, menuButtonHeading);

        applyPopupContentBidiDir(content);

        expect(flexHeading.hasAttribute('dir')).toBe(false);
        expect(restorableHeading.hasAttribute('dir')).toBe(false);
        expect(buttonHeading.hasAttribute('dir')).toBe(false);
        expect(menuButtonHeading.hasAttribute('dir')).toBe(false);
        expect(content.hasAttribute('dir')).toBe(false);
    });

    test('applyPopupContentBidiDir preserves existing dir and skips headings/paragraphs inside pre or code', () => {
        const { h } = createDomShim();
        const presetHeading = h('h3', { dir: 'ltr' }, 'عنوان');
        const presetParagraph = h('p', { dir: 'rtl' }, 'Text');
        const preHeading = h('h4', {}, 'Code heading');
        const codeParagraph = h('p', {}, 'Code text');
        const content = h(
            'div',
            { class: 'popup-content', dir: 'ltr' },
            presetHeading,
            presetParagraph,
            h('pre', {}, preHeading),
            h('code', {}, codeParagraph),
            'نص عربي',
        );

        applyPopupContentBidiDir(content);
        applyPopupContentBidiDir(null);

        expect(content.getAttribute('dir')).toBe('ltr');
        expect(presetHeading.getAttribute('dir')).toBe('ltr');
        expect(presetParagraph.getAttribute('dir')).toBe('rtl');
        expect(preHeading.hasAttribute('dir')).toBe(false);
        expect(codeParagraph.hasAttribute('dir')).toBe(false);
    });

    test('applyToastBidiDir sets dir="auto" on toast title and message while leaving .toast without dir', () => {
        const { h } = createDomShim();
        const title = h('div', { class: 'toast-title' }, 'World Info');
        const message = h('div', { class: 'toast-message' }, 'تم حذف رسالتك المباشرة مع Nova.');
        const toast = h('div', { class: 'toast toast-success' }, title, message);

        applyToastBidiDir(toast);

        expect(toast.hasAttribute('dir')).toBe(false);
        expect(title.getAttribute('dir')).toBe('auto');
        expect(message.getAttribute('dir')).toBe('auto');
    });

    test('applyToastBidiDir supports custom multi-class options, preserves existing dir, and handles null inputs', () => {
        const { h } = createDomShim();
        const customTitle = h('div', { class: 'custom-title extra-title' }, 'Title');
        const customMessage = h('div', { class: 'custom-msg primary', dir: 'ltr' }, 'Message');
        const toast = h('div', { class: 'toast' }, customTitle, customMessage);

        applyToastBidiDir(toast, {
            titleClass: 'custom-title extra-title',
            messageClass: 'custom-msg primary',
        });
        applyToastBidiDir(toast, null);
        applyToastBidiDir(null, null);

        expect(customTitle.getAttribute('dir')).toBe('auto');
        expect(customMessage.getAttribute('dir')).toBe('ltr');
        expect(toast.hasAttribute('dir')).toBe(false);
    });

    test('public/scripts/popup.js imports and calls applyPopupContentBidiDir after assigning this.content', () => {
        const source = readRepoFile('../public/scripts/popup.js');
        expect(source).toMatch(/import \{ applyPopupContentBidiDir \} from '\.\/popup-bidi\.js';/);
        const contentAssignIdx = source.indexOf('this.content.innerHTML = \'\';');
        const callIdx = source.indexOf('applyPopupContentBidiDir(this.content);', contentAssignIdx);
        expect(contentAssignIdx).toBeGreaterThan(-1);
        expect(callIdx).toBeGreaterThan(contentAssignIdx);
    });

    test('public/script.js imports and calls applyToastBidiDir inside toastr.subscribe', () => {
        const source = readRepoFile('../public/script.js');
        expect(source).toMatch(/import \{ applyToastBidiDir \} from '\.\/scripts\/popup-bidi\.js';/);
        const subscribeStart = source.indexOf('toastr.subscribe(function (args) {');
        const subscribeEnd = source.indexOf('});', subscribeStart);
        const subscribeBlock = source.slice(subscribeStart, subscribeEnd);
        expect(subscribeBlock).toContain('applyToastBidiDir($toast[0], args.options);');
    });
});
