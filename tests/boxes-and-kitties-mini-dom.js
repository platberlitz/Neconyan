/* global globalThis */
// A small page object for Boxes & Kitties view tests: real selectors through css-select, events that bubble,
// focus, dataset and connection state. Frames and resize observations are counted so teardown can be checked.
import { is, selectAll, selectOne } from 'css-select';

const kebab = name => name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`);

export class MiniNode {
    constructor() {
        this.childNodes = [];
        this.parentNode = null;
        this.listeners = new Map();
    }

    get firstChild() { return this.childNodes[0] ?? null; }
    get lastChild() { return this.childNodes.at(-1) ?? null; }
    get children() { return this.childNodes.filter(node => node instanceof MiniElement); }
    get firstElementChild() { return this.children[0] ?? null; }
    get parentElement() { return this.parentNode instanceof MiniElement ? this.parentNode : null; }
    get nextSibling() { return this.siblingAt(1); }
    get previousSibling() { return this.siblingAt(-1); }
    get nextElementSibling() {
        const list = this.parentNode?.childNodes ?? [];
        return list.slice(list.indexOf(this) + 1).find(node => node instanceof MiniElement) ?? null;
    }
    get isConnected() {
        let node = this;
        while (node.parentNode) node = node.parentNode;
        return node === globalThis.document?.documentElement;
    }

    // Tree order only: 2 when the other node comes before this one, 4 when it comes after.
    compareDocumentPosition(other) {
        const root = globalThis.document.documentElement;
        const order = [root];
        for (const node of order) order.splice(order.indexOf(node) + 1, 0, ...node.childNodes);
        const at = order.indexOf(this) - order.indexOf(other);
        return at > 0 ? 2 : at < 0 ? 4 : 0;
    }

    siblingAt(step) {
        const list = this.parentNode?.childNodes ?? [];
        const at = list.indexOf(this);
        return at < 0 ? null : list[at + step] ?? null;
    }

    get textContent() { return this.childNodes.map(child => child.textContent).join(''); }
    set textContent(value) {
        this.replaceChildren();
        if (value !== '' && value !== null && value !== undefined) this.append(String(value));
    }

    adopt(item) {
        const node = item instanceof MiniNode ? item : new MiniText(String(item));
        node.parentNode?.removeChild(node);
        node.parentNode = this;
        return node;
    }

    // Adopting takes the node out of its old place first, which may be here.
    append(...items) {
        const nodes = items.map(item => this.adopt(item));
        this.childNodes.push(...nodes);
    }
    appendChild(node) { this.append(node); return node; }
    prepend(...items) {
        const nodes = items.map(item => this.adopt(item));
        this.childNodes.unshift(...nodes);
    }
    insertBefore(node, ref) {
        const adopted = this.adopt(node);
        const at = ref ? this.childNodes.indexOf(ref) : -1;
        if (at < 0) this.childNodes.push(adopted);
        else this.childNodes.splice(at, 0, adopted);
        return node;
    }
    removeChild(node) {
        this.childNodes = this.childNodes.filter(child => child !== node);
        node.parentNode = null;
        return node;
    }
    remove() { this.parentNode?.removeChild(this); }
    before(...items) { for (const item of items) this.parentNode?.insertBefore(item, this); }
    after(...items) {
        const parent = this.parentNode;
        if (!parent) return;
        const next = this.nextSibling;
        for (const item of items) parent.insertBefore(item, next);
    }
    replaceWith(...items) { this.before(...items); this.remove(); }
    replaceChildren(...items) {
        for (const child of [...this.childNodes]) child.remove();
        this.append(...items);
    }
    contains(node) {
        for (let at = node; at; at = at.parentNode) if (at === this) return true;
        return false;
    }

    addEventListener(type, listener, options = {}) {
        if (!listener || options?.signal?.aborted) return;
        const list = this.listeners.get(type) ?? [];
        const entry = { listener, once: Boolean(options?.once) };
        list.push(entry);
        this.listeners.set(type, list);
        options?.signal?.addEventListener('abort', () => this.removeEventListener(type, listener));
    }
    removeEventListener(type, listener) {
        this.listeners.set(type, (this.listeners.get(type) ?? []).filter(entry => entry.listener !== listener));
    }
    listenerCount(type) { return (this.listeners.get(type) ?? []).length; }
    dispatchEvent(event) {
        if (!event.target) Object.defineProperty(event, 'target', { value: this, configurable: true });
        for (let node = this; node; node = event.bubbles ? node.parentNode : null) {
            Object.defineProperty(event, 'currentTarget', { value: node, configurable: true });
            for (const entry of [...(node.listeners.get(event.type) ?? [])]) {
                if (entry.once) node.removeEventListener(event.type, entry.listener);
                entry.listener.call(node, event);
            }
            if (event.stopped) break;
        }
        return !event.defaultPrevented;
    }
}

export class MiniText extends MiniNode {
    constructor(data) { super(); this.data = data; }
    get textContent() { return this.data; }
    set textContent(value) { this.data = String(value); }
}

export class MiniEvent {
    constructor(type, init = {}) {
        Object.assign(this, { bubbles: true, ...init, type, defaultPrevented: false, stopped: false });
    }
    preventDefault() { this.defaultPrevented = true; }
    stopPropagation() { this.stopped = true; }
}

const adapter = {
    isTag: node => node instanceof MiniElement,
    existsOne: (test, nodes) => nodes.some(node => node instanceof MiniElement && (test(node) || adapter.existsOne(test, node.childNodes))),
    getAttributeValue: (element, name) => element.getAttribute(name) ?? undefined,
    getChildren: node => node.childNodes,
    getName: element => element.localName,
    getParent: node => node.parentNode,
    getSiblings: node => (node.parentNode ? node.parentNode.childNodes : [node]),
    getText: node => node.textContent,
    hasAttrib: (element, name) => element.hasAttribute(name),
    removeSubsets: nodes => nodes.filter((node, index) => nodes.indexOf(node) === index && !nodes.some(other => other !== node && other.contains(node))),
    findAll: (test, nodes) => nodes.flatMap(node => (node instanceof MiniElement ? [...(test(node) ? [node] : []), ...adapter.findAll(test, node.childNodes)] : [])),
    findOne: (test, nodes) => {
        for (const node of nodes) {
            if (!(node instanceof MiniElement)) continue;
            if (test(node)) return node;
            const found = adapter.findOne(test, node.childNodes);
            if (found) return found;
        }
        return null;
    },
};

export class MiniElement extends MiniNode {
    constructor(tag) {
        super();
        this.localName = String(tag).toLowerCase();
        this.tagName = this.localName.toUpperCase();
        this.attributes = new Map();
        this.rect = { width: 0, height: 0 };
        const element = this;
        this.dataset = new Proxy({}, {
            set: (_target, key, value) => { element.setAttribute(`data-${kebab(String(key))}`, value); return true; },
            get: (_target, key) => (typeof key === 'string' ? element.getAttribute(`data-${kebab(key)}`) ?? undefined : undefined),
            has: (_target, key) => element.hasAttribute(`data-${kebab(String(key))}`),
            deleteProperty: (_target, key) => { element.removeAttribute(`data-${kebab(String(key))}`); return true; },
        });
        const styles = new Map();
        this.style = new Proxy({
            setProperty: (name, value) => { styles.set(name, String(value)); },
            removeProperty: (name) => { styles.delete(name); },
            getPropertyValue: name => styles.get(name) ?? '',
        }, {
            get: (target, key) => (key in target ? target[key] : styles.get(key) ?? ''),
            set: (_target, key, value) => { styles.set(key, String(value)); return true; },
        });
        this.classList = {
            add: (...names) => { this.className = [...new Set([...this.classNames(), ...names])].join(' '); },
            remove: (...names) => { this.className = this.classNames().filter(name => !names.includes(name)).join(' '); },
            contains: name => this.classNames().includes(name),
            toggle: (name, force) => {
                const on = force ?? !this.classList.contains(name);
                if (on) this.classList.add(name); else this.classList.remove(name);
                return on;
            },
        };
    }

    classNames() { return this.className.split(/\s+/).filter(Boolean); }
    setAttribute(name, value) { this.attributes.set(name, String(value)); }
    getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
    hasAttribute(name) { return this.attributes.has(name); }
    getAttributeNames() { return [...this.attributes.keys()]; }
    removeAttribute(name) { this.attributes.delete(name); }
    toggleAttribute(name, force) {
        const on = force ?? !this.hasAttribute(name);
        if (on) this.setAttribute(name, ''); else this.removeAttribute(name);
        return on;
    }

    get id() { return this.getAttribute('id') ?? ''; }
    set id(value) { this.setAttribute('id', value); }
    get className() { return this.getAttribute('class') ?? ''; }
    set className(value) { this.setAttribute('class', value); }
    get hidden() { return this.hasAttribute('hidden'); }
    set hidden(value) { this.toggleAttribute('hidden', Boolean(value)); }
    get disabled() { return this.hasAttribute('disabled'); }
    set disabled(value) { this.toggleAttribute('disabled', Boolean(value)); }

    querySelector(selector) { return selectOne(selector, this, { adapter, context: this }); }
    querySelectorAll(selector) { return selectAll(selector, this, { adapter, context: this }); }
    matches(selector) { return is(this, selector, { adapter }); }
    closest(selector) {
        for (let node = this; node instanceof MiniElement; node = node.parentNode) if (node.matches(selector)) return node;
        return null;
    }

    click() {
        if (this.disabled) return;
        this.dispatchEvent(new MiniEvent('click'));
    }
    focus() { globalThis.document.activeElement = this; }
    blur() { if (globalThis.document.activeElement === this) globalThis.document.activeElement = globalThis.document.body; }
    getBoundingClientRect() { return { top: 0, left: 0, ...this.rect, right: this.rect.width, bottom: this.rect.height }; }
    getClientRects() { return this.rect.width ? [this.getBoundingClientRect()] : []; }
    getAnimations() { return []; }
    scrollIntoView() {}
    scrollTo() {}
}

/**
 * Installs the page globals and returns the controls a test needs: pending frames, resize observations and the root.
 */
export function installMiniDom() {
    const html = new MiniElement('html');
    const head = new MiniElement('head');
    const body = new MiniElement('body');
    html.append(head, body);
    const frames = new Map();
    let frameId = 0;
    const observed = new Set();
    const doc = new MiniNode();
    Object.assign(doc, {
        documentElement: html,
        head,
        body,
        activeElement: body,
        hidden: false,
        visibilityState: 'visible',
        styleSheets: [],
        baseURI: 'http://localhost/',
        createElement: tag => new MiniElement(tag),
        createElementNS: (_ns, tag) => new MiniElement(tag),
        createTextNode: text => new MiniText(text),
        getElementById: id => html.querySelector(`#${globalThis.CSS.escape(id)}`),
        querySelector: selector => html.querySelector(selector),
        querySelectorAll: selector => html.querySelectorAll(selector),
    });
    class ResizeObserverStub {
        constructor(callback) { this.callback = callback; }
        observe(target) { observed.add(target); }
        unobserve(target) { observed.delete(target); }
        disconnect() { observed.clear(); }
    }
    Object.assign(globalThis, {
        document: doc,
        window: globalThis,
        Node: MiniNode,
        Element: MiniElement,
        HTMLElement: MiniElement,
        HTMLLinkElement: class {},
        HTMLInputElement: class {},
        HTMLTextAreaElement: class {},
        HTMLSelectElement: class {},
        HTMLButtonElement: class {},
        HTMLAnchorElement: class {},
        CSS: { escape: value => String(value).replace(/[^a-zA-Z0-9_-]/g, ch => `\\${ch}`) },
        matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
        requestAnimationFrame: (callback) => { frameId += 1; frames.set(frameId, callback); return frameId; },
        cancelAnimationFrame: (id) => { frames.delete(id); },
        ResizeObserver: ResizeObserverStub,
        KeyboardEvent: MiniEvent,
        Event: MiniEvent,
    });
    return {
        document: doc,
        frames,
        observed,
        runFrames() {
            const due = [...frames.values()];
            frames.clear();
            for (const callback of due) callback(0);
        },
        mount(node) { body.append(node); return node; },
    };
}

/** Lets pending promise callbacks and dynamic imports settle. */
export async function settle(rounds = 8) {
    for (let i = 0; i < rounds; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
}

/** Waits until the check returns something truthy, for lazily imported modules. */
export async function waitFor(check, tries = 400) {
    for (let i = 0; i < tries; i += 1) {
        const value = check();
        if (value) return value;
        await new Promise(resolve => setTimeout(resolve, 0));
    }
    throw new Error('waitFor: condition never held');
}
