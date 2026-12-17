/* global globalThis */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

class FakeClassList {
    constructor(element) {
        this._element = element;
        this._set = new Set();
    }
    add(...names) {
        for (const name of names) {
            if (name) this._set.add(name);
        }
    }
    remove(...names) {
        for (const name of names) this._set.delete(name);
    }
    contains(name) {
        return this._set.has(name);
    }
}

class FakeHTMLElement {
    constructor(tagName = 'div', classes = [], attrs = {}, text = '') {
        this.tagName = tagName.toUpperCase();
        this.nodeType = 1;
        this.classList = new FakeClassList(this);
        this.classList.add(...classes);
        this.attributes = { ...attrs };
        this.style = {};
        this.children = [];
        this.listeners = new Map();
        this.textContent = text;
        this.value = '';
        this.rows = 1;
        this.tabIndex = 0;
        this.src = '';
        this._innerHTML = '';
        const self = this;
        this.dataset = new Proxy({}, {
            get(_, prop) {
                return self.attributes[`data-${prop}`];
            },
            set(_, prop, val) {
                self.attributes[`data-${prop}`] = String(val);
                return true;
            },
            deleteProperty(_, prop) {
                delete self.attributes[`data-${prop}`];
                return true;
            },
        });
    }

    get innerHTML() {
        return this._innerHTML;
    }

    set innerHTML(value) {
        this._innerHTML = String(value);
    }

    getAttribute(name) {
        return Object.hasOwn(this.attributes, name) ? this.attributes[name] : null;
    }

    setAttribute(name, value) {
        this.attributes[name] = String(value);
    }

    append(...nodes) {
        this.children.push(...nodes);
    }

    insertBefore(node) {
        this.children.unshift(node);
    }

    addEventListener(type, fn) {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
    }

    removeEventListener(type, fn) {
        const list = this.listeners.get(type) ?? [];
        this.listeners.set(type, list.filter(item => item !== fn));
    }

    querySelector(selector) {
        return this.querySelectorAll(selector)[0] ?? null;
    }

    querySelectorAll(selector) {
        const out = [];
        const match = (el) => {
            if (selector.startsWith('.')) return el.classList.contains(selector.slice(1));
            if (selector === '[data-result]') return Object.hasOwn(el.attributes, 'data-result');
            if (selector === '[autofocus]') return Object.hasOwn(el.attributes, 'autofocus');
            const attrEq = selector.match(/^\[([^=]+)="([^"]*)"\]$/);
            if (attrEq) return el.attributes[attrEq[1]] === attrEq[2];
            return false;
        };
        const walk = (el) => {
            for (const child of el.children) {
                if (child instanceof FakeHTMLElement) {
                    if (match(child)) out.push(child);
                    walk(child);
                }
            }
        };
        walk(this);
        return out;
    }

    cloneNode() {
        const copy = new FakeHTMLElement(this.tagName, [...this.classList._set], { ...this.attributes }, this.textContent);
        copy.showModal = () => {};
        copy.close = () => {};
        copy.children = this.children.map(child => child.cloneNode());
        return copy;
    }
}

function installPopupDom() {
    const templateAttrs = {
        'popup-button-save': 'Speichern',
        'popup-button-yes': 'Ja',
        'popup-button-no': 'Nein',
        'popup-button-cancel': 'Abbrechen',
        'popup-button-import': 'Importieren',
        'popup-button-crop': 'Zuschneiden',
    };

    const okButton = new FakeHTMLElement('div', ['popup-button-ok', 'menu_button', 'result-control'], { 'data-result': '1', 'data-i18n': 'Delete' }, 'Delete');
    const cancelButton = new FakeHTMLElement('div', ['popup-button-cancel', 'menu_button', 'result-control'], { 'data-result': '0', 'data-i18n': 'Cancel' }, 'Cancel');
    const controls = new FakeHTMLElement('div', ['popup-controls']);
    controls.append(okButton, cancelButton);
    const cropImage = new FakeHTMLElement('img', ['popup-crop-image']);
    const cropWrap = new FakeHTMLElement('div', ['popup-crop-wrap']);
    cropWrap.append(cropImage);

    const dialog = new FakeHTMLElement('dialog', ['popup']);
    dialog.append(
        new FakeHTMLElement('div', ['popup-body']),
        new FakeHTMLElement('div', ['popup-content']),
        new FakeHTMLElement('textarea', ['popup-input']),
        new FakeHTMLElement('div', ['popup-inputs']),
        controls,
        new FakeHTMLElement('div', ['popup-button-close'], { 'data-result': '0' }),
        cropWrap,
    );
    const contentRoot = new FakeHTMLElement('div');
    contentRoot.append(dialog);

    const template = {
        getAttribute: (name) => templateAttrs[name] ?? null,
        content: contentRoot,
    };

    globalThis.HTMLElement = FakeHTMLElement;
    globalThis.jQuery = function JQueryDummy() {};
    globalThis.$ = () => ({ append: jest.fn(), cropper: jest.fn() });
    globalThis.document = {
        querySelector: (selector) => (selector === '#popup_template' ? template : null),
        createElement: (tag) => new FakeHTMLElement(tag),
    };
}

describe('Popup default and custom button captions', () => {
    let prevHTMLElement;
    let prevJQuery;
    let prevDollar;
    let prevDocument;

    beforeEach(() => {
        prevHTMLElement = globalThis.HTMLElement;
        prevJQuery = globalThis.jQuery;
        prevDollar = globalThis.$;
        prevDocument = globalThis.document;
        installPopupDom();
    });

    afterEach(() => {
        globalThis.HTMLElement = prevHTMLElement;
        globalThis.jQuery = prevJQuery;
        globalThis.$ = prevDollar;
        globalThis.document = prevDocument;
    });

    async function loadPopup() {
        jest.resetModules();
        await jest.unstable_mockModule('../public/lib/dialog-polyfill.esm.js', () => ({ default: { registerDialog: jest.fn(), reposition: jest.fn() } }));
        await jest.unstable_mockModule('../public/scripts/RossAscends-mods.js', () => ({ shouldSendOnEnter: jest.fn(() => false) }));
        await jest.unstable_mockModule('../public/scripts/i18n.js', () => ({ t: strings => strings.join('') }));
        await jest.unstable_mockModule('../public/scripts/power-user.js', () => ({ power_user: { never_resize_avatars: false }, toastPositionClasses: {} }));
        await jest.unstable_mockModule('../public/scripts/utils.js', () => ({
            clamp: v => v,
            removeFromArray: jest.fn(),
            runAfterAnimation: jest.fn(),
            uuidv4: () => 'popup-test-id',
        }));
        await jest.unstable_mockModule('../public/scripts/popup-bidi.js', () => ({ applyPopupContentBidiDir: jest.fn() }));
        return await import('../public/scripts/popup.js');
    }

    test('TEXT, CONFIRM, INPUT, and CROP default buttons keep translated template captions without overwriting dataset.i18n', async () => {
        const { Popup, POPUP_TYPE } = await loadPopup();

        const textPopup = new Popup('Hello', POPUP_TYPE.TEXT, '', { cancelButton: true });
        expect(textPopup.okButton.textContent).toBe('OK');
        expect(textPopup.okButton.dataset.i18n).toBe('OK');
        expect(textPopup.cancelButton.textContent).toBe('Abbrechen');
        expect(textPopup.cancelButton.dataset.i18n).toBeUndefined();

        const confirmPopup = new Popup('Sure?', POPUP_TYPE.CONFIRM);
        expect(confirmPopup.okButton.textContent).toBe('Ja');
        expect(confirmPopup.okButton.dataset.i18n).toBeUndefined();
        expect(confirmPopup.cancelButton.textContent).toBe('Nein');
        expect(confirmPopup.cancelButton.dataset.i18n).toBeUndefined();

        const inputPopup = new Popup('Name?', POPUP_TYPE.INPUT);
        expect(inputPopup.okButton.textContent).toBe('Speichern');
        expect(inputPopup.okButton.dataset.i18n).toBeUndefined();
        expect(inputPopup.cancelButton.textContent).toBe('Abbrechen');
        expect(inputPopup.cancelButton.dataset.i18n).toBeUndefined();

        const cropPopup = new Popup('Crop', POPUP_TYPE.CROP, '', { cropImage: 'data:image/png;base64,AA==' });
        expect(cropPopup.okButton.textContent).toBe('Zuschneiden');
        expect(cropPopup.okButton.dataset.i18n).toBeUndefined();
        expect(cropPopup.cancelButton.textContent).toBe('Abbrechen');
        expect(cropPopup.cancelButton.dataset.i18n).toBeUndefined();
    });

    test('custom string okButton and cancelButton keep their textContent and dataset.i18n', async () => {
        const { Popup, POPUP_TYPE } = await loadPopup();

        const customPopup = new Popup('Confirm?', POPUP_TYPE.CONFIRM, '', {
            okButton: 'Overwrite',
            cancelButton: 'Keep current',
        });
        expect(customPopup.okButton.textContent).toBe('Overwrite');
        expect(customPopup.okButton.dataset.i18n).toBe('Overwrite');
        expect(customPopup.cancelButton.textContent).toBe('Keep current');
        expect(customPopup.cancelButton.dataset.i18n).toBe('Keep current');
    });
});
