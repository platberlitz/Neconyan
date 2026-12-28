/* global globalThis, window */
import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';

jest.unstable_mockModule('../public/scripts/power-user.js', () => ({
    power_user: { stscript: { matching: 'fuzzy', autocomplete: { autoHide: false } } },
}));
jest.unstable_mockModule('../public/scripts/utils.js', () => ({ debounce: fn => fn, escapeRegex: value => value }));
jest.unstable_mockModule('../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((acc, part, index) => acc + part + (values[index] ?? ''), ''),
    translate: value => value,
}));
const { AutoComplete } = await import('../public/scripts/autocomplete/AutoComplete.js');

/** An element that accepts whatever the constructor builds, with real listeners. */
function element() {
    const node = new EventTarget();
    return Object.assign(node, {
        classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
        dataset: {}, style: {}, isConnected: false,
        setAttribute() {}, append() {}, remove() {},
    });
}

/** Counts the listeners that are still registered on a target. */
function countedTarget() {
    const target = new EventTarget();
    const live = new Set();
    const add = target.addEventListener.bind(target);
    const remove = target.removeEventListener.bind(target);
    target.addEventListener = (type, handler) => { live.add(`${type}`); add(type, handler); };
    target.removeEventListener = (type, handler) => { live.delete(`${type}`); remove(type, handler); };
    return Object.assign(target, { live });
}

function createInput() {
    const input = element();
    input.isConnected = true;
    input.closest = () => ({});
    return input;
}

/** Opens the list the way show() does once it has found something to offer. */
function open(ac) {
    ac.isActive = true;
    ac.followPage(true);
}

beforeEach(() => {
    globalThis.document = { createElement: element, body: element() };
    globalThis.MutationObserver = class { observe() {} disconnect() {} };
    globalThis.window = Object.assign(countedTarget(), { visualViewport: countedTarget() });
});

afterEach(() => {
    delete globalThis.document;
    delete globalThis.window;
    delete globalThis.MutationObserver;
});

const listeners = () => [...window.live, ...[...window.visualViewport.live].map(type => `viewport ${type}`)];

test('an input that never opens its list leaves nothing on the window', () => {
    for (let i = 0; i < 20; i++) new AutoComplete(createInput(), () => false, async () => null, true);
    expect(listeners()).toEqual([]);
});

test('the open list follows the viewport and lets go when it closes', () => {
    const ac = new AutoComplete(createInput(), () => true, async () => null, true);
    ac.updatePositionDebounced = jest.fn();
    open(ac);
    expect(listeners()).toEqual(['resize', 'viewport resize', 'viewport scroll']);
    window.dispatchEvent(new Event('resize'));
    window.visualViewport.dispatchEvent(new Event('scroll'));
    expect(ac.updatePositionDebounced).toHaveBeenCalledTimes(2);

    ac.hide();
    expect(listeners()).toEqual([]);
    window.dispatchEvent(new Event('resize'));
    expect(ac.updatePositionDebounced).toHaveBeenCalledTimes(2);
});

test('an input removed while its list is open is let go at the next viewport change', () => {
    const input = createInput();
    const ac = new AutoComplete(input, () => true, async () => null, true);
    ac.updatePositionDebounced = jest.fn();
    open(ac);
    input.isConnected = false;
    window.dispatchEvent(new Event('resize'));
    expect(ac.isActive).toBe(false);
    expect(ac.updatePositionDebounced).not.toHaveBeenCalled();
    expect(listeners()).toEqual([]);
});

test('an input put back into the page still follows the viewport', () => {
    const input = createInput();
    const ac = new AutoComplete(input, () => true, async () => null, true);
    ac.updatePositionDebounced = jest.fn();
    input.isConnected = false;
    window.dispatchEvent(new Event('resize'));
    input.isConnected = true;
    open(ac);
    window.dispatchEvent(new Event('resize'));
    expect(ac.updatePositionDebounced).toHaveBeenCalledTimes(1);
});
