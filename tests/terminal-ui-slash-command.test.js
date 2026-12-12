/* global document */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';

jest.unstable_mockModule('../public/lib.js', () => ({
    hljs: { registerLanguage: jest.fn(), highlightElement: jest.fn() },
}));
jest.unstable_mockModule('../public/script.js', () => ({
    substituteParams: text => text,
}));
jest.unstable_mockModule('../public/scripts/autocomplete/MacroAutoCompleteHelper.js', () => ({
    findUnclosedScopes: () => [],
    buildMacroAutoCompleteResult: async () => null,
}));

const { SlashCommandParser } = await import('../public/scripts/slash-commands/SlashCommandParser.js');
const { setSlashCommandParserSettingsGetter } = await import('../public/scripts/slash-commands/SlashCommandParserConfig.js');
const { SlashCommand } = await import('../public/scripts/slash-commands/SlashCommand.js');
const { ARGUMENT_TYPE, SlashCommandArgument } = await import('../public/scripts/slash-commands/SlashCommandArgument.js');
const { SlashCommandEnumValue } = await import('../public/scripts/slash-commands/SlashCommandEnumValue.js');
const terminalUi = await import('../public/scripts/extensions/third-party/Neconyan-Terminal-UI/index.js');

setSlashCommandParserSettingsGetter(() => ({ flags: {} }));

function createDomHarness() {
    class MiniClassList {
        #classes = new Set();

        add(...tokens) {
            for (const token of tokens) {
                if (token) this.#classes.add(String(token));
            }
        }

        remove(...tokens) {
            for (const token of tokens) this.#classes.delete(String(token));
        }

        toggle(token, force) {
            if (force === true) {
                this.#classes.add(token);
                return true;
            }
            if (force === false) {
                this.#classes.delete(token);
                return false;
            }
            if (this.#classes.has(token)) {
                this.#classes.delete(token);
                return false;
            }
            this.#classes.add(token);
            return true;
        }

        contains(token) {
            return this.#classes.has(token);
        }

        toString() {
            return [...this.#classes].join(' ');
        }
    }

    class MiniNode {
        constructor(tagName = 'div') {
            this.tagName = String(tagName).toUpperCase();
            this.id = '';
            this.classList = new MiniClassList();
            this.dataset = {};
            this.children = [];
            this.parentElement = null;
            this.attributes = new Map();
            this.hidden = false;
            this.disabled = false;
            this.value = '';
            this.checked = false;
            this.type = '';
            this.title = '';
            this._text = '';
            this._listeners = new Map();
        }

        get className() {
            return this.classList.toString();
        }

        set className(value) {
            this.classList = new MiniClassList();
            for (const token of String(value ?? '').split(/\s+/)) {
                if (token) this.classList.add(token);
            }
        }

        get textContent() {
            if (this.children.length === 0) return this._text;
            return this.children.map(child => child.textContent).join('');
        }

        set textContent(value) {
            this.children = [];
            this._text = String(value ?? '');
        }

        get innerHTML() {
            return this.textContent;
        }

        set innerHTML(value) {
            this.children = [];
            this._text = String(value ?? '').replace(/<[^>]+>/g, '');
        }

        setAttribute(name, value) {
            const str = String(value);
            this.attributes.set(name, str);
            if (name === 'id') this.id = str;
            else if (name === 'class') this.className = str;
            else if (name.startsWith('data-')) {
                const key = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
                this.dataset[key] = str;
            }
        }

        getAttribute(name) {
            if (name === 'id') return this.id || null;
            if (name === 'class') return this.className || null;
            return this.attributes.get(name) ?? null;
        }

        append(...items) {
            for (const item of items) {
                if (!item) continue;
                if (item.tagName === '#FRAGMENT') {
                    this.append(...item.children);
                    continue;
                }
                if (typeof item === 'string') {
                    this._text += item;
                    continue;
                }
                item.parentElement = this;
                this.children.push(item);
            }
        }

        appendChild(item) {
            this.append(item);
            return item;
        }

        remove() {
            if (!this.parentElement) return;
            this.parentElement.children = this.parentElement.children.filter(child => child !== this);
            this.parentElement = null;
        }

        cloneNode(deep = false) {
            const copy = new MiniNode(this.tagName);
            copy.id = this.id;
            copy.className = this.className;
            copy.dataset = { ...this.dataset };
            copy.hidden = this.hidden;
            copy.disabled = this.disabled;
            copy.value = this.value;
            copy.checked = this.checked;
            copy.type = this.type;
            copy.title = this.title;
            copy._text = this._text;
            copy.attributes = new Map(this.attributes);
            if (deep) {
                for (const child of this.children) copy.appendChild(child.cloneNode(true));
            }
            return copy;
        }

        addEventListener(type, fn, options = {}) {
            const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
            const signal = typeof options === 'object' ? options?.signal : null;
            if (signal?.aborted) return;
            if (!this._listeners.has(type)) this._listeners.set(type, []);
            const entry = { fn, capture };
            this._listeners.get(type).push(entry);
            signal?.addEventListener('abort', () => this.removeEventListener(type, fn, options), { once: true });
        }

        removeEventListener(type, fn, options = {}) {
            const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
            const list = this._listeners.get(type);
            if (!list) return;
            this._listeners.set(type, list.filter(entry => entry.fn !== fn || entry.capture !== capture));
        }

        dispatchEvent(event) {
            let stopped = false;
            let immediateStopped = false;
            let defaultPrevented = false;
            const path = [];
            for (let cur = this; cur; cur = cur.parentElement) path.push(cur);
            if (!path.includes(doc)) path.push(doc);

            const wrapped = {
                type: event.type,
                key: event.key,
                bubbles: Boolean(event.bubbles),
                cancelable: Boolean(event.cancelable),
                isComposing: Boolean(event.isComposing),
                shiftKey: Boolean(event.shiftKey),
                ctrlKey: Boolean(event.ctrlKey),
                altKey: Boolean(event.altKey),
                metaKey: Boolean(event.metaKey),
                target: this,
                get defaultPrevented() { return defaultPrevented; },
                preventDefault() {
                    defaultPrevented = true;
                    event.preventDefault?.();
                },
                stopPropagation() { stopped = true; },
                stopImmediatePropagation() {
                    stopped = true;
                    immediateStopped = true;
                },
            };

            const invoke = (node, wantCapture) => {
                const list = [...(node._listeners.get(event.type) ?? [])];
                for (const entry of list) {
                    if (entry.capture !== wantCapture) continue;
                    entry.fn.call(node, wrapped);
                    if (immediateStopped) return;
                }
            };

            for (const node of [...path].reverse()) {
                if (stopped) break;
                if (node !== this) invoke(node, true);
            }
            if (!stopped) {
                for (const entry of [...(this._listeners.get(event.type) ?? [])]) {
                    entry.fn.call(this, wrapped);
                    if (immediateStopped) break;
                }
            }
            if (event.bubbles) {
                for (const node of path) {
                    if (stopped) break;
                    if (node !== this) invoke(node, false);
                }
            }
            return !defaultPrevented;
        }

        matchesSimple(simple) {
            let rest = simple.trim();
            if (!rest) return false;
            const tagMatch = rest.match(/^[a-zA-Z0-9_-]+/);
            if (tagMatch) {
                if (this.tagName !== tagMatch[0].toUpperCase()) return false;
                rest = rest.slice(tagMatch[0].length);
            }
            while (rest.length > 0) {
                if (rest.startsWith('#')) {
                    const m = rest.slice(1).match(/^[^\s.#[\]>]+/);
                    if (!m || this.id !== m[0]) return false;
                    rest = rest.slice(1 + m[0].length);
                } else if (rest.startsWith('.')) {
                    const m = rest.slice(1).match(/^[^\s.#[\]>]+/);
                    if (!m || !this.classList.contains(m[0])) return false;
                    rest = rest.slice(1 + m[0].length);
                } else if (rest.startsWith('[')) {
                    const m = rest.match(/^\[([^=\]]+)(?:=([^\]]+))?\]/);
                    if (!m) return false;
                    const attrVal = this.getAttribute(m[1]);
                    if (m[2] !== undefined ? attrVal !== m[2].replace(/^['"]|['"]$/g, '') : attrVal === null) return false;
                    rest = rest.slice(m[0].length);
                } else {
                    return false;
                }
            }
            return true;
        }

        matchesChain(selector) {
            const parts = selector.trim().replace(/\s*>\s*/g, ' > ').split(/\s+/);
            const check = (node, idx) => {
                if (idx < 0) return true;
                if (parts[idx] === '>') return false;
                if (!node || !node.matchesSimple(parts[idx])) return false;
                if (idx === 0) return true;
                if (parts[idx - 1] === '>') return check(node.parentElement, idx - 2);
                for (let anc = node.parentElement; anc; anc = anc.parentElement) {
                    if (check(anc, idx - 1)) return true;
                }
                return false;
            };
            return check(this, parts.length - 1);
        }

        querySelectorAll(selector) {
            const selectors = selector.split(',').map(s => s.trim()).filter(Boolean);
            const results = [];
            const walk = node => {
                for (const child of node.children) {
                    if (selectors.some(sel => child.matchesChain(sel))) results.push(child);
                    walk(child);
                }
            };
            walk(this);
            return results;
        }

        querySelector(selector) {
            return this.querySelectorAll(selector)[0] ?? null;
        }

        closest(selector) {
            const selectors = selector.split(',').map(s => s.trim()).filter(Boolean);
            for (let cur = this; cur; cur = cur.parentElement) {
                if (selectors.some(sel => cur.matchesChain?.(sel))) return cur;
            }
            return null;
        }
    }

    const doc = new MiniNode('#DOCUMENT');
    doc.documentElement = new MiniNode('html');
    doc.body = new MiniNode('body');
    doc.documentElement.appendChild(doc.body);
    doc.appendChild(doc.documentElement);
    doc.createElement = tag => new MiniNode(tag);
    doc.createDocumentFragment = () => new MiniNode('#FRAGMENT');
    doc.getElementById = id => {
        const walk = node => {
            if (node.id === id) return node;
            for (const child of node.children) {
                const found = walk(child);
                if (found) return found;
            }
            return null;
        };
        return walk(doc.body);
    };

    const extensionsSettings = doc.createElement('div');
    extensionsSettings.id = 'extensions_settings2';
    const topbarInner = doc.createElement('div');
    topbarInner.id = 'sb-topbar-inner';
    const topbarBrand = doc.createElement('div');
    topbarBrand.className = 'sb-topbar-brand';
    topbarInner.appendChild(topbarBrand);
    const homeHost = doc.createElement('div');
    homeHost.id = 'neconyan-home-host';
    const homeIntro = doc.createElement('div');
    homeIntro.className = 'neconyan-home-intro';
    const homeCat = doc.createElement('div');
    homeCat.className = 'neconyan-home-cat';
    homeIntro.appendChild(homeCat);
    homeHost.appendChild(homeIntro);
    const sendTextarea = doc.createElement('textarea');
    sendTextarea.id = 'send_textarea';
    const convInput = doc.createElement('textarea');
    convInput.id = 'sb_conversation_input';
    doc.body.append(extensionsSettings, topbarInner, homeHost, sendTextarea, convInput);

    return { doc, sendTextarea, convInput };
}

function makeEnterKeydown() {
    return {
        type: 'keydown',
        key: 'Enter',
        bubbles: true,
        cancelable: true,
        isComposing: false,
        shiftKey: false,
        ctrlKey: false,
        altKey: false,
        metaKey: false,
        preventDefault: jest.fn(),
    };
}

let savedCommands;
let dom;
let context;

beforeEach(() => {
    savedCommands = Object.getOwnPropertyDescriptors(SlashCommandParser.commands);
    dom = createDomHarness();
    global.document = dom.doc;
    global.MutationObserver = class {
        observe() {}
        disconnect() {}
    };
    global.toastr = { info: jest.fn(), success: jest.fn(), warning: jest.fn(), error: jest.fn() };
    global.NeconyanShell = { isKittylessChosen: () => false, setKittylessOverride: jest.fn() };
    context = {
        extensionSettings: {},
        saveSettingsDebounced: jest.fn(),
        SlashCommandParser,
        SlashCommand,
        SlashCommandArgument,
        SlashCommandEnumValue,
        ARGUMENT_TYPE,
        shouldSendOnEnter: () => true,
        executeSlashCommandsOnChatInput: jest.fn(async () => ({})),
        executeSlashCommandsWithOptions: jest.fn(async () => ({})),
    };
    global.SillyTavern = { getContext: () => context };
});

afterEach(() => {
    terminalUi.disable();
    for (const key of Reflect.ownKeys(SlashCommandParser.commands)) {
        delete SlashCommandParser.commands[key];
    }
    Object.defineProperties(SlashCommandParser.commands, savedCommands);
    delete global.document;
    delete global.MutationObserver;
    delete global.toastr;
    delete global.NeconyanShell;
    delete global.SillyTavern;
});

describe('Termeownal UI /nnterm primary command and silent /sbterm alias', () => {
    test('activate registers enumerable nnterm and non-enumerable sbterm alias with empty aliases', async () => {
        terminalUi.activate();

        expect(Object.keys(SlashCommandParser.commands)).toContain('nnterm');
        expect(Object.keys(SlashCommandParser.commands)).not.toContain('sbterm');
        expect(Object.hasOwn(SlashCommandParser.commands, 'sbterm')).toBe(true);
        expect(SlashCommandParser.commands.sbterm).toBe(SlashCommandParser.commands.nnterm);
        expect(SlashCommandParser.commands.nnterm.name).toBe('nnterm');
        expect(SlashCommandParser.commands.nnterm.aliases).toEqual([]);

        const parser = new SlashCommandParser();
        const sbResult = await parser.getNameAt('/sb', 3);
        const nnResult = await parser.getNameAt('/nn', 3);
        expect(sbResult.optionList.map(o => o.name)).not.toContain('sbterm');
        expect(nnResult.optionList.map(o => o.name)).toContain('nnterm');
        expect(await parser.getNameAt('/sbterm', 7)).toBeNull();
        expect(await parser.getNameAt('/sbterm on', 10)).toBeNull();

        expect(parser.parse('/nnterm palette terminal-amber').executorList[0].command).toBe(SlashCommandParser.commands.nnterm);
        expect(parser.parse('/sbterm palette terminal-amber').executorList[0].command).toBe(SlashCommandParser.commands.nnterm);

        const host = document.createElement('div');
        host.append(SlashCommandParser.commands.nnterm.renderHelpDetails('nnterm'));
        expect(host.textContent).toContain('/nnterm');
        expect(host.textContent).not.toContain('sbterm');
    });

    test('both nnterm and sbterm callbacks apply identical settings', async () => {
        terminalUi.activate();
        const { nnterm, sbterm } = SlashCommandParser.commands;
        const settings = () => context.extensionSettings['Neconyan-Terminal-UI'];

        await nnterm.callback({}, 'on');
        expect(settings().enabled).toBe(true);
        await nnterm.callback({}, 'palette terminal-amber');
        expect(settings().palette).toBe('terminal-amber');
        await nnterm.callback({}, 'kittyless on');
        expect(settings().kittyless).toBe(true);
        await nnterm.callback({}, 'off');
        expect(settings().enabled).toBe(false);

        await sbterm.callback({}, 'on');
        expect(settings().enabled).toBe(true);
        await sbterm.callback({}, 'palette phosphor-green');
        expect(settings().palette).toBe('phosphor-green');
        await sbterm.callback({}, 'kittyless off');
        expect(settings().kittyless).toBeNull();
        await sbterm.callback({}, 'kittyless on');
        expect(settings().kittyless).toBe(true);
        await sbterm.callback({}, 'off');
        expect(settings().enabled).toBe(false);
    });

    test('owned-command interception on main and conversation inputs accepts both /nnterm and /sbterm', async () => {
        terminalUi.activate();
        await SlashCommandParser.commands.nnterm.callback({}, 'on');

        for (const cmd of ['/nnterm palette terminal-amber', '/sbterm palette phosphor-green']) {
            dom.sendTextarea.value = cmd;
            const mainEvt = makeEnterKeydown();
            dom.sendTextarea.dispatchEvent(mainEvt);
            expect(mainEvt.preventDefault).toHaveBeenCalled();
            expect(dom.sendTextarea.value).toBe('');
        }
        await Promise.resolve();
        expect(context.executeSlashCommandsOnChatInput).toHaveBeenNthCalledWith(1, '/nnterm palette terminal-amber', expect.objectContaining({ clearChatInput: false }));
        expect(context.executeSlashCommandsOnChatInput).toHaveBeenNthCalledWith(2, '/sbterm palette phosphor-green', expect.objectContaining({ clearChatInput: false }));

        for (const cmd of ['/nnterm on', '/sbterm off']) {
            dom.convInput.value = cmd;
            const convEvt = makeEnterKeydown();
            dom.convInput.dispatchEvent(convEvt);
            expect(convEvt.preventDefault).toHaveBeenCalled();
            expect(dom.convInput.value).toBe('');
            await new Promise(resolve => setImmediate(resolve));
        }
        expect(context.executeSlashCommandsWithOptions).toHaveBeenNthCalledWith(1, '/nnterm on', expect.objectContaining({ handleExecutionErrors: true }));
        expect(context.executeSlashCommandsWithOptions).toHaveBeenNthCalledWith(2, '/sbterm off', expect.objectContaining({ handleExecutionErrors: true }));
    });

    test('does not overwrite or delete a pre-existing foreign sbterm command', () => {
        const foreignCommand = SlashCommand.fromProps({ name: 'sbterm', callback: jest.fn(), helpString: 'Foreign' });
        SlashCommandParser.addCommandObject(foreignCommand);

        terminalUi.activate();
        expect(SlashCommandParser.commands.sbterm).toBe(foreignCommand);
        expect(SlashCommandParser.commands.nnterm).toBeDefined();

        terminalUi.disable();
        expect(SlashCommandParser.commands.nnterm).toBeUndefined();
        expect(SlashCommandParser.commands.sbterm).toBe(foreignCommand);
    });

    test('disable removes both commands when owned and enable restores both', () => {
        terminalUi.activate();
        expect(SlashCommandParser.commands.nnterm).toBeDefined();
        expect(SlashCommandParser.commands.sbterm).toBeDefined();

        terminalUi.disable();
        expect(Object.hasOwn(SlashCommandParser.commands, 'nnterm')).toBe(false);
        expect(Object.hasOwn(SlashCommandParser.commands, 'sbterm')).toBe(false);

        terminalUi.enable();
        expect(Object.hasOwn(SlashCommandParser.commands, 'nnterm')).toBe(true);
        expect(Object.hasOwn(SlashCommandParser.commands, 'sbterm')).toBe(true);
        expect(SlashCommandParser.commands.sbterm).toBe(SlashCommandParser.commands.nnterm);
        expect(Object.keys(SlashCommandParser.commands)).not.toContain('sbterm');
    });

    test('rendered drawer hint and Home glossary reference /nnterm and contain no /sbterm', async () => {
        terminalUi.activate();
        await SlashCommandParser.commands.nnterm.callback({}, 'on');

        const hint = document.querySelector('#sbterm-settings-drawer .sbterm-command-hint');
        expect(hint?.textContent).toContain('/nnterm');
        expect(hint?.textContent).not.toContain('/sbterm');

        const glossaryCommands = document.querySelectorAll('.sbterm-command-glossary-command').map(node => node.textContent);
        expect(glossaryCommands[0]).toBe('/nnterm');
        expect(glossaryCommands.join(' ')).not.toContain('/sbterm');
    });

    test('source guard: Termeownal UI and assistant tools topic contain zero /sbterm occurrences', () => {
        const indexSource = readFileSync(new URL('../public/scripts/extensions/third-party/Neconyan-Terminal-UI/index.js', import.meta.url), 'utf8');
        const toolsSource = readFileSync(new URL('../public/scripts/neconyan-assistant-knowledge/tools.js', import.meta.url), 'utf8');
        expect(indexSource).not.toContain('/sbterm');
        expect(toolsSource).not.toContain('/sbterm');
    });
});
