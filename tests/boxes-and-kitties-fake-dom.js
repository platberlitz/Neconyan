/* global globalThis */
// A small DOM for Boxes & Kitties browser-module tests: elements, text nodes,
// attributes, dataset, classList, focus and simple CSS selectors
// (tag, #id, .class, [attr], [attr="v"], :not(...), descendant and child).

const kebab = name => name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`);
const camel = name => name.replace(/-([a-z0-9])/g, (_, ch) => ch.toUpperCase());

function parseCompound(text) {
    const parts = { tag: '', id: '', classes: [], attrs: [], nots: [] };
    let rest = text.trim();
    const tag = /^[a-zA-Z][\w-]*|^\*/.exec(rest);
    if (tag) {
        parts.tag = tag[0] === '*' ? '' : tag[0].toLowerCase();
        rest = rest.slice(tag[0].length);
    }
    while (rest) {
        let m;
        if ((m = /^#([\w-]+)/.exec(rest))) parts.id = m[1];
        else if ((m = /^\.([\w-]+)/.exec(rest))) parts.classes.push(m[1]);
        else if ((m = /^\[([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/.exec(rest))) parts.attrs.push([m[1], m[2] ?? m[3] ?? m[4]]);
        else if ((m = /^:not\(([^)]*)\)/.exec(rest))) parts.nots.push(parseCompound(m[1]));
        else throw new Error(`Unsupported selector: ${text}`);
        rest = rest.slice(m[0].length);
    }
    return parts;
}

function parseSelector(selector) {
    return selector.split(',').map((group) => {
        const tokens = group.trim().replace(/\s*>\s*/g, ' > ').split(/\s+/);
        const steps = [];
        let combinator = ' ';
        for (const token of tokens) {
            if (token === '>') { combinator = '>'; continue; }
            steps.push({ combinator, compound: parseCompound(token) });
            combinator = ' ';
        }
        return steps;
    });
}

function matchesCompound(element, c) {
    if (!(element instanceof FakeElement)) return false;
    if (c.tag && element.localName !== c.tag) return false;
    if (c.id && element.getAttribute('id') !== c.id) return false;
    for (const cls of c.classes) if (!element.classList.contains(cls)) return false;
    for (const [name, value] of c.attrs) {
        if (!element.hasAttribute(name)) return false;
        if (value !== undefined && element.getAttribute(name) !== value) return false;
    }
    for (const not of c.nots) if (matchesCompound(element, not)) return false;
    return true;
}

function matchesSteps(element, steps, index = steps.length - 1) {
    if (!matchesCompound(element, steps[index].compound)) return false;
    if (index === 0) return true;
    const { combinator } = steps[index];
    let parent = element.parentNode;
    if (combinator === '>') return parent instanceof FakeElement && matchesSteps(parent, steps, index - 1);
    while (parent instanceof FakeElement) {
        if (matchesSteps(parent, steps, index - 1)) return true;
        parent = parent.parentNode;
    }
    return false;
}

export class FakeNode {
    constructor() {
        this.childNodes = [];
        this.parentNode = null;
    }
    get firstChild() { return this.childNodes[0] ?? null; }
    get lastChild() { return this.childNodes.at(-1) ?? null; }
    get nextSibling() { const list = this.parentNode?.childNodes ?? []; return list[list.indexOf(this) + 1] ?? null; }
    get isConnected() { let node = this; while (node.parentNode) node = node.parentNode; return node === globalThis.document?.documentElement; }
    get textContent() { return this.childNodes.map(child => child.textContent).join(''); }
    set textContent(value) {
        for (const child of [...this.childNodes]) child.remove();
        if (value !== '' && value !== null && value !== undefined) this.append(new FakeText(String(value)));
    }
    adopt(node) {
        const item = node instanceof FakeNode ? node : new FakeText(String(node));
        if (item.fragment) return [...item.childNodes].flatMap(child => this.adopt(child));
        item.parentNode?.removeChild(item);
        item.parentNode = this;
        return [item];
    }
    append(...nodes) { for (const node of nodes) this.childNodes.push(...this.adopt(node)); }
    appendChild(node) { this.append(node); return node; }
    prepend(...nodes) { this.insertBefore(nodes.length === 1 ? nodes[0] : nodes, this.firstChild); }
    insertBefore(node, ref) {
        const items = (Array.isArray(node) ? node : [node]).flatMap(item => this.adopt(item));
        const at = ref ? this.childNodes.indexOf(ref) : -1;
        this.childNodes.splice(at < 0 ? this.childNodes.length : at, 0, ...items);
        return node;
    }
    removeChild(node) {
        this.childNodes = this.childNodes.filter(child => child !== node);
        node.parentNode = null;
        if (globalThis.document?.activeElement && node.contains(globalThis.document.activeElement)) globalThis.document.activeElement = globalThis.document.body;
        return node;
    }
    replaceChild(next, old) { this.insertBefore(next, old); this.removeChild(old); return old; }
    remove() { this.parentNode?.removeChild(this); }
    replaceChildren(...nodes) { for (const child of [...this.childNodes]) child.remove(); this.append(...nodes); }
    replaceWith(...nodes) { const parent = this.parentNode; if (!parent) return; parent.insertBefore(nodes, this); this.remove(); }
    before(...nodes) { this.parentNode?.insertBefore(nodes, this); }
    after(...nodes) { const parent = this.parentNode; if (parent) parent.insertBefore(nodes, this.nextSibling); }
    contains(node) { for (let at = node; at; at = at.parentNode) if (at === this) return true; return false; }
}

export class FakeText extends FakeNode {
    constructor(data) {
        super();
        this.nodeType = 3;
        this.nodeValue = String(data);
    }
    get textContent() { return this.nodeValue; }
    set textContent(value) { this.nodeValue = String(value); }
    cloneNode() { return new FakeText(this.nodeValue); }
}

export class FakeElement extends FakeNode {
    constructor(tag) {
        super();
        this.nodeType = 1;
        this.localName = String(tag).toLowerCase();
        this.tagName = this.localName.toUpperCase();
        this.attributes = new Map();
        this.listeners = new Map();
        this.style = Object.defineProperty({}, 'setProperty', { value(name, value) { this[name] = String(value); } });
        this.scrollTop = 0;
        this.scrollLeft = 0;
        this.scrollHeight = 0;
        this.clientHeight = 0;
        this.clientWidth = 360;
        this.inert = false;
        this.value = '';
        this.checked = false;
        const element = this;
        this.dataset = new Proxy({}, {
            get: (_, key) => (typeof key === 'string' ? element.getAttribute(`data-${kebab(key)}`) ?? undefined : undefined),
            set: (_, key, value) => { element.setAttribute(`data-${kebab(key)}`, value); return true; },
            deleteProperty: (_, key) => { element.removeAttribute(`data-${kebab(key)}`); return true; },
            has: (_, key) => element.hasAttribute(`data-${kebab(key)}`),
            ownKeys: () => [...element.attributes.keys()].filter(name => name.startsWith('data-')).map(name => camel(name.slice(5))),
            getOwnPropertyDescriptor: (_, key) => (element.hasAttribute(`data-${kebab(key)}`) ? { enumerable: true, configurable: true, value: element.getAttribute(`data-${kebab(key)}`) } : undefined),
        });
        this.classList = {
            contains: name => element.className.split(/\s+/).includes(name),
            add: (...names) => { element.className = [...new Set([...element.className.split(/\s+/), ...names])].filter(Boolean).join(' '); },
            remove: (...names) => { element.className = element.className.split(/\s+/).filter(name => !names.includes(name)).join(' '); },
            toggle: (name, force) => {
                const on = force === undefined ? !element.classList.contains(name) : Boolean(force);
                if (on) element.classList.add(name);
                else element.classList.remove(name);
                return on;
            },
        };
    }
    get className() { return this.getAttribute('class') ?? ''; }
    set className(value) { this.setAttribute('class', value); }
    get id() { return this.getAttribute('id') ?? ''; }
    set id(value) { this.setAttribute('id', value); }
    get hidden() { return this.hasAttribute('hidden'); }
    set hidden(value) { if (value) this.setAttribute('hidden', ''); else this.removeAttribute('hidden'); }
    get disabled() { return this.hasAttribute('disabled'); }
    set disabled(value) { if (value) this.setAttribute('disabled', ''); else this.removeAttribute('disabled'); }
    get open() { return this.hasAttribute('open'); }
    get children() { return this.childNodes.filter(child => child instanceof FakeElement); }
    get childElementCount() { return this.children.length; }
    get firstElementChild() { return this.children[0] ?? null; }
    get parentElement() { return this.parentNode instanceof FakeElement ? this.parentNode : null; }
    cloneNode(deep = false) {
        const clone = new FakeElement(this.localName);
        for (const [name, value] of this.attributes) clone.setAttribute(name, value);
        if (deep) clone.append(...this.childNodes.map(child => child.cloneNode(true)));
        return clone;
    }
    setAttribute(name, value) {
        this.attributes.set(name, String(value));
        if (name === 'value') this.value = String(value);
    }
    getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
    hasAttribute(name) { return this.attributes.has(name); }
    removeAttribute(name) { this.attributes.delete(name); }
    toggleAttribute(name, force) {
        const on = force === undefined ? !this.hasAttribute(name) : Boolean(force);
        if (on) this.setAttribute(name, ''); else this.removeAttribute(name);
        return on;
    }
    getAttributeNames() { return [...this.attributes.keys()]; }
    addEventListener(type, fn) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]); }
    removeEventListener(type, fn) { this.listeners.set(type, (this.listeners.get(type) ?? []).filter(item => item !== fn)); }
    dispatch(type, extra = {}) {
        const event = { type, target: this, currentTarget: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...extra };
        for (const fn of this.listeners.get(type) ?? []) fn(event);
        return event;
    }
    click() { if (!this.disabled && !this.isInert()) this.dispatch('click'); }
    isInert() { for (let at = this; at instanceof FakeElement; at = at.parentNode) if (at.inert) return true; return false; }
    focus() { if (!this.disabled && !this.isInert()) globalThis.document.activeElement = this; }
    blur() { if (globalThis.document.activeElement === this) globalThis.document.activeElement = globalThis.document.body; }
    getBoundingClientRect() {
        const [width, height] = [this.clientWidth, this.clientHeight || 0];
        return { left: 0, top: 0, right: width, bottom: height, width, height };
    }
    scrollTo({ left = 0, top } = {}) { this.scrollLeft = left; if (top !== undefined) this.scrollTop = top; }
    scrollIntoView() {}
    matches(selector) { return parseSelector(selector).some(steps => matchesSteps(this, steps)); }
    closest(selector) {
        for (let at = this; at instanceof FakeElement; at = at.parentNode) if (at.matches(selector)) return at;
        return null;
    }
    querySelectorAll(selector) {
        const groups = parseSelector(selector);
        const found = [];
        const walk = (node) => {
            for (const child of node.children) {
                if (groups.some(steps => matchesSteps(child, steps))) found.push(child);
                walk(child);
            }
        };
        walk(this);
        return found;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
}

/** Installs the fake document, window and Node on globalThis; returns the document. */
export function installFakeDom() {
    const documentElement = new FakeElement('html');
    const body = new FakeElement('body');
    documentElement.append(body);
    const document = {
        documentElement,
        body,
        activeElement: body,
        hidden: false,
        createElement: tag => new FakeElement(tag),
        createElementNS: (_ns, tag) => new FakeElement(tag),
        createTextNode: text => new FakeText(text),
        createComment: () => new FakeText(''),
        createDocumentFragment: () => Object.assign(new FakeElement('fragment'), { fragment: true }),
        getElementById: id => documentElement.querySelector(`#${id}`),
        querySelector: selector => documentElement.querySelector(selector),
        querySelectorAll: selector => documentElement.querySelectorAll(selector),
        addEventListener() {},
        removeEventListener() {},
    };
    globalThis.Node = FakeNode;
    globalThis.document = document;
    globalThis.window = {
        innerWidth: 1280,
        matchMedia: () => ({ matches: true }),
        addEventListener() {},
        removeEventListener() {},
    };
    globalThis.addEventListener = globalThis.removeEventListener = () => {};
    globalThis.matchMedia = () => ({ matches: false });
    globalThis.ResizeObserver = class { observe() {} disconnect() {} };
    globalThis.requestAnimationFrame = fn => setTimeout(fn, 0);
    globalThis.cancelAnimationFrame = id => clearTimeout(id);
    return document;
}

/** Visible text of a node, ignoring nodes marked aria-hidden. */
export function textOf(node) {
    if (node instanceof FakeText) return node.nodeValue;
    if (node.getAttribute?.('aria-hidden') === 'true') return '';
    return node.childNodes.map(textOf).join('');
}
