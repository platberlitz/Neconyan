/* global globalThis */
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

import { tableForKey } from '../public/scripts/locale-assembly.js';
import { localizeControls } from '../public/scripts/ui-localization.js';

// A small stand-in page for panels built in JS. Its translation pass is the app's own: translateElement() from i18n.js and
// localizeControls(), in the order the page's observer runs them when a panel is inserted.

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const FILTER = { SHOW_ELEMENT: 1, SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 };
const attributeName = property => `data-${property.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)}`;

class PageElement {
    constructor(tag) {
        this.nodeType = ELEMENT_NODE;
        this.tagName = tag.toUpperCase();
        this.attributes = {};
        this.childNodes = [];
        this.parentElement = null;
        this.className = '';
        this.style = {};
        this.dataset = new Proxy({}, {
            get: (_, property) => this.getAttribute(attributeName(property)) ?? undefined,
            set: (_, property, value) => { this.setAttribute(attributeName(property), value); return true; },
        });
        this.classList = { toggle() {} };
    }
    getAttribute(name) { return Object.hasOwn(this.attributes, name) ? this.attributes[name] : null; }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    hasAttribute(name) { return Object.hasOwn(this.attributes, name); }
    removeAttribute(name) { delete this.attributes[name]; }
    toggleAttribute(name, on) { if (on) this.setAttribute(name, ''); else this.removeAttribute(name); }
    addEventListener() {}
    append(...children) {
        for (const child of children) {
            const node = typeof child === 'string' ? { nodeType: TEXT_NODE, data: child } : child;
            node.parentElement = this;
            this.childNodes.push(node);
        }
    }
    prepend(...children) {
        const existing = this.childNodes;
        this.childNodes = [];
        this.append(...children, ...existing);
    }
    replaceChildren(...children) {
        this.childNodes = [];
        this.append(...children);
    }
    get textContent() { return this.childNodes.map(node => node.data ?? node.textContent).join(''); }
    set textContent(text) { this.replaceChildren(String(text)); }
    /** Every node below this one, in page order, without the branches `skip` names. */
    * below(skip = () => false) {
        for (const node of this.childNodes) {
            if (skip(node)) continue;
            yield node;
            if (node.nodeType === ELEMENT_NODE) yield* node.below(skip);
        }
    }
    all(test) { return [...this.below()].filter(node => node.nodeType === ELEMENT_NODE && test(node)); }
    // The panels under test mark names with data-i18n-ignore only, so that is the one protected selector known here.
    matches(selector) { return selector.includes('[data-i18n-ignore]') && this.hasAttribute('data-i18n-ignore'); }
    closest(selector) { return this.matches(selector) ? this : this.parentElement?.closest(selector) ?? null; }
    querySelectorAll(selector) {
        if (selector !== '[data-i18n]') throw new Error(`Unknown selector: ${selector}`);
        return this.all(node => node.hasAttribute('data-i18n'));
    }
}

/**
 * Installs the stand-in page with one language's two tables.
 * @param {{ dictionary: Record<string, string>, scoped: Record<string, string> }} tables
 */
export function installPage({ dictionary, scoped }) {
    const document = {
        createElement: tag => new PageElement(tag),
        createTreeWalker(root, _show, { acceptNode }) {
            const nodes = root.below(node => acceptNode(node) === FILTER.FILTER_REJECT);
            return { nextNode: () => nodes.next().value ?? null };
        },
    };
    Object.assign(globalThis, { document, Node: { ELEMENT_NODE, TEXT_NODE, COMMENT_NODE: 8 }, NodeFilter: FILTER });

    const source = readFileSync(new URL('../public/scripts/i18n.js', import.meta.url), 'utf8');
    const i18n = vm.createContext({ localeData: dictionary, scopedData: scoped, tableForKey, rememberLocalizedAttribute() {} });
    for (const name of ['lookupTable', 'translateElement']) vm.runInContext(source.match(new RegExp(`^function ${name}\\([\\s\\S]*?^}`, 'm'))[0], i18n);

    return {
        document,
        /** What translate() returns once the language is loaded. */
        translate(text, key = null) {
            const table = tableForKey(key || text, dictionary, scoped);
            return Object.hasOwn(table, key || text) ? table[key || text] : text;
        },
        /** The page's own pass over a panel that was just inserted. */
        localize(root) {
            root.querySelectorAll('[data-i18n]').forEach(i18n.translateElement);
            localizeControls(root, dictionary);
        },
        remove() {
            for (const name of ['document', 'Node', 'NodeFilter']) delete globalThis[name];
        },
    };
}
