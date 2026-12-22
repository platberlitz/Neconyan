import { describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { loadIsolated, managerFixture } from './pinned-prompt-test-support.js';

class Element {
    constructor(tag, doc) {
        this.tagName = tag; this.doc = doc; this.children = []; this.attributes = new Map(); this.dataset = {}; this.listeners = new Map();
        this.textContent = ''; this.className = ''; this.hidden = false;
        this.classList = { contains: name => this.className.split(' ').includes(name), add: name => { this.className += ' ' + name; }, remove: name => { this.className = this.className.split(' ').filter(value => value !== name).join(' '); },
            toggle: (name, on) => { this.classList.remove(name); if (on) this.classList.add(name); } };
    }
    get ownerDocument() { return this.doc; }
    contains(node) { return node === this || this.children.some(child => child.contains(node)); }
    closest(selector) { return selector === '[data-pm-identifier]' && this.dataset.pmIdentifier ? this : this.parentElement?.closest(selector) ?? null; }
    /** Only the chips' buttons matter here, so their wrappers are left out. */
    set innerHTML(html) {
        [...this.children].forEach(child => child.remove());
        for (const [, attributes, content] of html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)) {
            const button = this.doc.createElement('button');
            for (const [, key, value] of attributes.matchAll(/([\w-]+)="([^"]*)"/g)) button.setAttribute(key, value);
            button.className = button.getAttribute('class');
            button.dataset = { setId: button.getAttribute('data-set-id'), optionId: button.getAttribute('data-option-id') ?? undefined };
            button.textContent = content.replace(/<[^>]*>/g, '');
            this.append(button);
        }
    }
    querySelectorAll(selector) {
        return this.children.filter(child => selector.split(',').some(part => {
            const name = part.trim().match(/^\.([\w-]+)/)?.[1];
            const attributes = [...part.matchAll(/\[([\w-]+)="([^"]*)"\]/g)];
            return child.classList.contains(name) && attributes.every(([, key, value]) => child.getAttribute(key) === value);
        }));
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
    setAttribute(key, value) { this.attributes.set(key, value); }
    getAttribute(key) { return this.attributes.get(key) ?? null; }
    removeAttribute(key) { this.attributes.delete(key); }
    addEventListener(key, listener) { this.listeners.set(key, [...(this.listeners.get(key) ?? []), listener]); }
    removeEventListener(key, listener) { this.listeners.set(key, (this.listeners.get(key) ?? []).filter(value => value !== listener)); }
    fire(key, event) { this.listeners.get(key)?.forEach(listener => listener(event)); }
    append(...children) { children.forEach(child => this.insertBefore(child, null)); }
    prepend(child) { this.insertBefore(child, this.children[0] ?? null); }
    insertBefore(child, sibling) {
        child.remove(); const index = sibling ? this.children.indexOf(sibling) : this.children.length;
        this.children.splice(index, 0, child); child.parentElement = this;
    }
    remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(child => child !== this); this.parentElement = null; }
    get firstElementChild() { return this.children[0]; }
    get lastElementChild() { return this.children.at(-1); }
    getBoundingClientRect() { return { width: this.doc.hostWidth }; }
    focus() { this.doc.activeElement = this; }
}

async function fixture({ ready = true, styled = true } = {}) {
    const doc = { hostWidth: 1036, createElement: tag => new Element(tag, doc) };
    doc.body = new Element('body', doc);
    doc.body.className = 'neconyan';
    const host = doc.createElement('div'); host.id = 'sheld';
    const link = doc.createElement('link'); link.id = 'neconyan-chat-widgets-stylesheet'; link.sheet = styled ? {} : null;
    doc.body.append(host, link);
    doc.getElementById = id => {
        const visit = node => node.id === id ? node : node.children.map(visit).find(Boolean);
        return visit(doc.body);
    };
    const media = new Element('media', doc); media.matches = true;
    const observers = [];
    class Observer {
        constructor(callback) { this.callback = callback; this.disconnect = jest.fn(); observers.push(this); }
        observe(target, options) { this.target = target; this.options = options; }
    }
    const win = new Element('window', doc);
    Object.assign(win, { matchMedia: () => media, queueMicrotask, MutationObserver: Observer, ResizeObserver: Observer });
    const events = { listeners: new Map(), on(key, listener) { this.listeners.set(key, [...(this.listeners.get(key) ?? []), listener]); },
        removeListener(key, listener) { this.listeners.set(key, this.listeners.get(key).filter(value => value !== listener)); },
        emit(key, data) { this.listeners.get(key)?.forEach(listener => listener(data)); } };
    const keys = ['PROMPT_MANAGER_UPDATED', 'CHATCOMPLETION_SOURCE_CHANGED', 'CHATCOMPLETION_MODEL_CHANGED', 'MAIN_API_CHANGED', 'CHAT_CHANGED', 'CHAT_LOADED',
        'SETTINGS_LOADED_AFTER', 'SETTINGS_UPDATED', 'PRESET_RENAMED', 'PRESET_DELETED', 'APP_READY', 'OAI_PRESET_CHANGED_BEFORE', 'OAI_PRESET_CHANGED_AFTER', 'PRESET_CHANGED'];
    const types = Object.fromEntries(keys.map(key => [key, key]));
    const storage = { isReady: ready, value: null, getItem() { return this.value; }, setItem: jest.fn(function (_, value) { this.value = value; }) };
    const { manager } = await managerFixture({
        './prompt-manager-lifecycle/index.js': { resolvePromptManagerScrollRestore: () => ({ shouldRestore: false }) },
    }, {
        document: { activeElement: null, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] },
        window: { matchMedia: () => ({ matches: false }) },
        HTMLElement: Element,
    });
    manager.serviceSettings.extensions.neconyan_pinned_prompts = { version: 1, identifiers: ['a', 'b'] };
    manager.notifyUpdated = () => events.emit(types.PROMPT_MANAGER_UPDATED);
    const state = { manager, name: 'A', api: 'openai', mode: 'roleplay', hasChat: true };
    const module = await loadIsolated('scripts/neconyan-chat-widgets.js', {
        '../script.js': { main_api: 'openai', this_chid: 1 }, './openai.js': { promptManager: manager, oai_settings: manager.serviceSettings },
        './events.js': { eventSource: events, event_types: types }, './util/AccountStorage.js': { accountStorage: storage },
    }, { document: doc, window: win });
    const controller = module.createChatWidgets({ getState: () => state, events, types, storage, doc, win });
    return { controller, module, doc, win, host, link, media, observers, events, types, storage, state, manager };
}

describe('desktop chat widget lifecycle', () => {
    test('one keyed view preserves focus through checked-state updates', async () => {
        const f = await fixture();
        const list = f.doc.getElementById('neconyan-pinned-prompts-content').lastElementChild;
        const button = list.firstElementChild.firstElementChild;
        button.focus(); button.fire('click');
        await Promise.resolve();
        expect(button.getAttribute('aria-checked')).toBe('false');
        expect(list.firstElementChild.firstElementChild).toBe(button);
        expect(f.doc.activeElement).toBe(button);
        f.manager.getPromptById('a').name = 'On';
        f.controller.refresh();
        expect(button.getAttribute('aria-label')).toBe('On');
        expect(button.getAttribute('data-i18n-ignore')).toBe('');
        expect(f.host.getAttribute('data-neconyan-chat-widgets')).toBe('side');
        expect(f.observers[0].options).toEqual({ attributes: true, attributeFilter: ['class', 'data-neconyan-chat-mode'] });
        f.controller.dispose();
        expect(f.host.children).toHaveLength(0);
        expect(f.observers.every(observer => observer.disconnect.mock.calls.length === 1)).toBe(true);
        expect([...f.events.listeners.values()].every(listeners => listeners.length === 0)).toBe(true);
    });
    test('styles must really load before mounting, and failed styles hide everything', async () => {
        const f = await fixture({ styled: false });
        expect(f.host.children).toHaveLength(0);
        f.link.sheet = {}; f.link.fire('load');
        await Promise.resolve();
        expect(f.host.children).toHaveLength(1);
        f.link.fire('error');
        expect(f.host.children).toHaveLength(0);
    });
    test('unchanged refreshes do not rewrite names, labels, titles or text nodes', async () => {
        const f = await fixture();
        const nodes = [];
        const visit = node => { nodes.push(node); node.children.forEach(visit); };
        visit(f.doc.getElementById('neconyan-chat-widgets'));
        const writes = [];
        nodes.forEach(node => {
            let text = node.textContent;
            Object.defineProperty(node, 'textContent', { get: () => text, set: value => { text = value; writes.push(['text', value]); } });
            const original = node.setAttribute.bind(node);
            node.setAttribute = (name, value) => { writes.push([name, value]); original(name, value); };
        });
        f.controller.refresh(); f.controller.refresh();
        expect(writes).toEqual([]);
        f.manager.getPromptById('a').name = 'New label';
        f.controller.refresh();
        expect(writes).toEqual([['aria-label', 'New label'], ['title', 'New label'], ['text', 'New label']]);
    });
    test('Hush retains the dock because it is a chat reading layout, not a separate fullscreen mode', async () => {
        const f = await fixture();
        f.doc.body.classList.add('hushstyle');
        f.controller.refresh();
        expect(f.host.getAttribute('data-neconyan-chat-widgets')).toBe('side');
        expect(f.doc.getElementById('neconyan-chat-widgets')).toBeDefined();
    });
    test.each(['conversation', 'story', 'meower'])('removes space in %s and rejects obsolete switches', async mode => {
        const f = await fixture();
        const button = f.doc.getElementById('neconyan-pinned-prompts-content').lastElementChild.firstElementChild.firstElementChild;
        f.state.mode = mode;
        button.fire('click');
        f.controller.refresh();
        expect(f.manager.getPromptOrderEntry(f.manager.activeCharacter, 'a').enabled).toBe(true);
        expect(f.host.children).toHaveLength(0);
        expect(f.host.getAttribute('data-neconyan-chat-widgets')).toBeNull();
    });
    test('phone resize synchronously removes nodes/space, without changing saved collapse', async () => {
        const f = await fixture();
        f.doc.getElementById('neconyan-pinned-prompts').firstElementChild.lastElementChild.fire('click');
        expect(f.host.getAttribute('data-neconyan-chat-widgets')).toBe('collapsed');
        expect(f.storage.value).toBe('true');
        f.media.matches = false; f.media.fire('change');
        expect(f.host.children).toHaveLength(0);
        expect(f.host.getAttribute('data-neconyan-chat-widgets')).toBeNull();
        f.media.matches = true; f.media.fire('change');
        expect(f.host.getAttribute('data-neconyan-chat-widgets')).toBe('collapsed');
        expect(f.storage.setItem).toHaveBeenCalledTimes(1);
    });
    test('real host border-box width selects stacked fallback without padding feedback', async () => {
        const f = await fixture();
        f.observers[1].callback([{ borderBoxSize: [{ inlineSize: 799 }], contentRect: { width: 567 } }]);
        await Promise.resolve();
        expect(f.host.getAttribute('data-neconyan-chat-widgets')).toBe('stacked');
        f.observers[1].callback([{ borderBoxSize: [{ inlineSize: 800 }], contentRect: { width: 568 } }]);
        await Promise.resolve();
        expect(f.host.getAttribute('data-neconyan-chat-widgets')).toBe('side');
    });
    test('preset-before clears projection until after, and API/Home/Terminal/no-chat/empty remove it', async () => {
        const f = await fixture();
        f.events.emit(f.types.OAI_PRESET_CHANGED_BEFORE);
        expect(f.host.children).toHaveLength(0);
        f.controller.refresh(); expect(f.host.children).toHaveLength(0);
        f.events.emit(f.types.OAI_PRESET_CHANGED_AFTER); await Promise.resolve();
        expect(f.host.children).toHaveLength(1);
        for (const property of ['api', 'hasChat']) {
            const previous = f.state[property]; f.state[property] = property === 'api' ? 'textgenerationwebui' : false;
            f.controller.refresh(); expect(f.host.children).toHaveLength(0);
            f.state[property] = previous; f.controller.refresh(); expect(f.host.children).toHaveLength(1);
        }
        for (const name of ['neconyan-home-visible', 'sbterm']) {
            f.doc.body.classList.add(name); f.controller.refresh(); expect(f.host.children).toHaveLength(0);
            f.doc.body.classList.remove(name); f.controller.refresh();
        }
        delete f.manager.serviceSettings.extensions.neconyan_pinned_prompts;
        const oldButton = f.doc.getElementById('neconyan-pinned-prompts-content').lastElementChild.firstElementChild.firstElementChild;
        f.controller.refresh(); expect(f.host.children).toHaveLength(0);
        oldButton.fire('click');
        expect(f.manager.getPromptOrderEntry(f.manager.activeCharacter, 'a').enabled).toBe(true);
    });
    test('chat changes follow the manager-selected order and never assign a character independently', async () => {
        const f = await fixture();
        const oldButton = f.doc.getElementById('neconyan-pinned-prompts-content').lastElementChild.firstElementChild.firstElementChild;
        f.manager.serviceSettings.prompt_order.push({ character_id: 7, order: [{ identifier: 'b', enabled: false }] });
        f.manager.activeCharacter = { id: 7 };
        f.events.emit(f.types.CHAT_CHANGED);
        await Promise.resolve();
        const list = f.doc.getElementById('neconyan-pinned-prompts-content').lastElementChild;
        expect(list.children).toHaveLength(1);
        expect(list.firstElementChild.firstElementChild.dataset.promptIdentifier).toBe('b');
        oldButton.fire('click');
        expect(f.manager.activeCharacter.id).toBe(7);
        expect(f.manager.getPromptOrderEntry({ id: 42 }, 'a').enabled).toBe(true);
    });
    test('boot retries only when storage is ready and shell initialisation is idempotent', async () => {
        const f = await fixture({ ready: false });
        expect(f.host.children).toHaveLength(0);
        f.controller.dispose();
        const first = f.module.initChatWidgets({ getMode: () => 'roleplay' });
        const second = f.module.initChatWidgets({ getMode: () => 'roleplay' });
        expect(first).toBe(second);
        expect(f.host.children).toHaveLength(0);
        f.storage.isReady = true; f.storage.value = 'true';
        f.events.emit(f.types.APP_READY); await Promise.resolve();
        expect(f.host.children).toHaveLength(1);
        expect(f.host.getAttribute('data-neconyan-chat-widgets')).toBe('collapsed');
        expect(f.storage.setItem).not.toHaveBeenCalled();
    });
});

describe('option chips of pinned prompts', () => {
    const option = (id, on) => ({ id, name: id, text: `Text ${id}`, on });
    const flags = { version: 1, sets: [
        { id: 'genres', name: 'Genre', pick: 'any', options: [option('comedy', true), option('horror', false)] },
        { id: 'pacing', name: 'Pacing', pick: 'one', options: [option('slowly', true), option('faster', false)] },
        { id: 'styles', name: '', pick: 'any', options: Array.from({ length: 8 }, (_, index) => option(`style${index}`, index === 0)) },
    ] };

    async function optionsFixture() {
        const f = await fixture();
        const prompt = f.manager.getPromptById('a');
        prompt.neconyan_options = structuredClone(flags);
        f.controller.refresh();
        const list = f.doc.getElementById('neconyan-pinned-prompts-content').lastElementChild;
        const [item, plain] = list.children;
        const [, options] = item.children;
        jest.spyOn(f.manager, 'setPromptOption');
        jest.spyOn(f.manager, 'setPromptEnabled');
        return { ...f, prompt, list, item, plain, options, chip: id => options.querySelector(`.prompt-manager-option-chip[data-option-id="${id}"]`), more: () => options.querySelector('.prompt-manager-option-more') };
    }

    /** The panel's guard listens in the capture phase, so it sees a press before the chip does. */
    async function press(options, button) {
        let stopped = false;
        const event = { preventDefault() {}, stopPropagation() { stopped = true; } };
        options.fire('click', event);
        if (!stopped) button.fire('click', event);
        await Promise.resolve();
    }

    test('sit under the switch of a prompt that has them, and nowhere else', async () => {
        const f = await optionsFixture();
        expect(f.item.classList.contains('has-options')).toBe(true);
        expect(f.options.hidden).toBe(false);
        expect(f.options.getAttribute('aria-label')).toBe('Shared');
        expect(f.options.children.map(button => [button.textContent, button.getAttribute('aria-pressed')])).toEqual([
            ['comedy', 'true'], ['horror', 'false'], ['slowly', 'true'], ['faster', 'false'], ['style0', 'true'], ['7 more', null]]);
        expect(f.plain.classList.contains('has-options')).toBe(false);
        expect(f.plain.children[1].hidden).toBe(true);
        expect(f.plain.children[1].children).toHaveLength(0);
        delete f.prompt.neconyan_options;
        f.controller.refresh();
        expect(f.item.classList.contains('has-options')).toBe(false);
        expect(f.options.hidden).toBe(true);
    });

    test('a chip switches its option through the shared path and never the whole prompt', async () => {
        const f = await optionsFixture();
        f.chip('horror').focus();
        await press(f.options, f.chip('horror'));
        expect(f.manager.setPromptOption).toHaveBeenCalledWith('a', 'genres', 'horror', true);
        expect(f.chip('horror').getAttribute('aria-pressed')).toBe('true');
        expect(f.doc.activeElement).toBe(f.chip('horror'));
        expect(f.prompt.content).toContain('Text comedy\nText horror');
        await press(f.options, f.chip('faster'));
        expect([f.chip('slowly'), f.chip('faster')].map(chip => chip.getAttribute('aria-pressed'))).toEqual(['false', 'true']);
        await press(f.options, f.chip('faster'));
        expect(f.chip('faster').getAttribute('aria-pressed')).toBe('false');
        expect(f.manager.setPromptEnabled).not.toHaveBeenCalled();
        expect(f.manager.getPromptOrderEntry(f.manager.activeCharacter, 'a').enabled).toBe(true);
    });

    test('dim with the whole-prompt switch and keep their state', async () => {
        const f = await optionsFixture();
        expect(f.item.classList.contains('is-off')).toBe(false);
        f.item.firstElementChild.fire('click');
        await Promise.resolve();
        expect(f.item.classList.contains('is-off')).toBe(true);
        expect(f.chip('comedy').getAttribute('aria-pressed')).toBe('true');
        expect(f.manager.setPromptOption).not.toHaveBeenCalled();
    });

    test('are left alone when nothing changed, and follow an equal-looking replacement', async () => {
        const f = await optionsFixture();
        const chip = f.chip('comedy');
        f.controller.refresh(); f.controller.refresh();
        expect(f.chip('comedy')).toBe(chip);
        const replacement = structuredClone(f.prompt);
        f.manager.serviceSettings.prompts[0] = replacement;
        f.controller.refresh();
        expect(f.chip('comedy')).not.toBe(chip);
        await press(f.options, f.chip('comedy'));
        expect(replacement.neconyan_options.sets[0].options[0].on).toBe(false);
    });

    test('open long sets only here, and forget them with the preset', async () => {
        const f = await optionsFixture();
        const before = structuredClone(f.prompt);
        await press(f.options, f.more());
        expect(f.more().textContent).toBe('Show fewer');
        expect(f.chip('style7')).not.toBeNull();
        expect(f.manager.openOptionSets.size).toBe(0);
        expect(f.prompt).toEqual(before);
        f.events.emit(f.types.OAI_PRESET_CHANGED_BEFORE);
        f.events.emit(f.types.OAI_PRESET_CHANGED_AFTER);
        await Promise.resolve();
        const options = f.doc.getElementById('neconyan-pinned-prompts-content').lastElementChild.firstElementChild.children[1];
        expect(options.querySelector('.prompt-manager-option-more').textContent).toBe('7 more');
    });

    test('ignore presses that belong to another preset or a closed panel', async () => {
        const f = await optionsFixture();
        const chip = f.chip('horror');
        f.state.name = f.manager.serviceSettings.preset_settings_openai = 'B';
        await press(f.options, chip);
        f.state.mode = 'conversation';
        await press(f.options, f.chip('horror'));
        expect(f.manager.setPromptOption).not.toHaveBeenCalled();
    });

    test('are styled for the desktop panel only, with theme colours', () => {
        const css = readFileSync(new URL('../public/css/neconyan-chat-widgets.css', import.meta.url), 'utf8');
        const start = css.indexOf('@media (min-width: 769px)');
        let depth = 0, end = css.indexOf('{', start);
        do { depth += css[end] === '{' ? 1 : css[end] === '}' ? -1 : 0; end++; } while (depth);
        const desktop = css.slice(start, end);
        const rules = css.split('\n').filter(line => /nn-pinned-(?:item|options)|prompt-manager-option/.test(line));
        expect(start).toBeGreaterThan(-1);
        expect(rules.length).toBeGreaterThan(8);
        for (const rule of rules) {
            expect(desktop).toContain(rule);
            expect(rule).not.toMatch(/!important|transition|animation|#[0-9a-f]{3,8}\b(?![^{]*\{)/i);
        }
    });
});
