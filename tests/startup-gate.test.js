/* global globalThis */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

// Only a browser can make a trusted tap, so the page is a small stand-in here.
class FakeElement {
    constructor(matches = []) {
        this.matchesList = matches;
        this.attributes = new Map();
        this.isConnected = true;
        this.click = jest.fn();
    }

    closest(selector) {
        return this.matchesList.some(name => selector.split(',').map(part => part.trim()).includes(name)) ? this : null;
    }

    setAttribute(name, value) { this.attributes.set(name, value); }
    removeAttribute(name) { this.attributes.delete(name); }
}

describe('taps made while extensions are still starting', () => {
    let listeners;
    let gate;
    const saved = {};

    const send = (type, target, { isTrusted = true, key } = {}) => {
        const event = { target, isTrusted, key, preventDefault: jest.fn(), stopImmediatePropagation: jest.fn() };
        listeners.get(type)?.(event);
        return event;
    };

    beforeEach(async () => {
        listeners = new Map();
        for (const name of ['window', 'Element', 'HTMLElement']) saved[name] = globalThis[name];
        globalThis.window = {
            addEventListener: (type, listener) => listeners.set(type, listener),
            removeEventListener: type => listeners.delete(type),
        };
        globalThis.Element = FakeElement;
        globalThis.HTMLElement = FakeElement;
        await jest.isolateModulesAsync(async () => {
            gate = await import('../public/scripts/startup-gate.js');
        });
    });

    afterEach(() => {
        for (const [name, value] of Object.entries(saved)) {
            if (value === undefined) delete globalThis[name];
            else globalThis[name] = value;
        }
    });

    test('keeps the last tap, shows it as waiting and presses it once startup ends', () => {
        const first = new FakeElement(['button']);
        const second = new FakeElement(['.interactable']);
        gate.holdTapsUntilStarted();
        expect(gate.isStarting()).toBe(true);

        expect(send('click', first).stopImmediatePropagation).toHaveBeenCalled();
        send('click', second);
        expect(first.attributes.size).toBe(0);
        expect(second.attributes.get('data-startup-waiting')).toBe('true');
        expect(second.attributes.get('aria-busy')).toBe('true');
        expect(second.click).not.toHaveBeenCalled();

        gate.finishStartup();
        gate.finishStartup();
        expect(gate.isStarting()).toBe(false);
        expect(first.click).not.toHaveBeenCalled();
        expect(second.click).toHaveBeenCalledTimes(1);
        expect(second.attributes.size).toBe(0);
        expect(listeners.size).toBe(0);
    });

    test('lets scripts, typing, dialogs and Home filters through', () => {
        gate.holdTapsUntilStarted();
        for (const [target, options] of [
            [new FakeElement(['button']), { isTrusted: false }],
            [new FakeElement(['textarea'])],
            [new FakeElement(['button', 'dialog'])],
            [new FakeElement(['button', '[data-recent-chat-filter]'])],
            [new FakeElement([])],
        ]) {
            expect(send('click', target, options).stopImmediatePropagation).not.toHaveBeenCalled();
        }
    });

    test('keeps Enter and Space on a control, but not other keys or typing', () => {
        const row = new FakeElement(['.interactable']);
        gate.holdTapsUntilStarted();
        expect(send('keydown', row, { key: 'Tab' }).stopImmediatePropagation).not.toHaveBeenCalled();
        expect(send('keydown', new FakeElement(['textarea']), { key: 'Enter' }).stopImmediatePropagation).not.toHaveBeenCalled();
        send('keydown', row, { key: 'Enter' });
        gate.finishStartup();
        expect(row.click).toHaveBeenCalledTimes(1);
    });

    test('hides the touch on Send from the iPhone fast tap, without cancelling its click', () => {
        gate.holdTapsUntilStarted();
        const event = send('touchend', new FakeElement(['#send_but']));
        expect(event.stopImmediatePropagation).toHaveBeenCalled();
        expect(event.preventDefault).not.toHaveBeenCalled();
        expect(send('touchend', new FakeElement(['button'])).stopImmediatePropagation).not.toHaveBeenCalled();
    });

    test('drops the tap when startup failed or its control is gone', () => {
        const control = new FakeElement(['button']);
        gate.holdTapsUntilStarted();
        gate.holdControl(control);
        gate.finishStartup({ replay: false });
        expect(control.click).not.toHaveBeenCalled();
        expect(control.attributes.size).toBe(0);
    });

    test('waits for an extension that is still setting itself up, even when that fails', async () => {
        let finish;
        let settled = false;
        gate.holdTapsUntilStarted();
        gate.waitBeforeStart(new Promise(resolve => { finish = resolve; }));
        gate.waitBeforeStart(Promise.reject(new Error('set-up failed')));
        const settling = gate.settleBeforeStart().then(() => { settled = true; });
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(settled).toBe(false);
        finish();
        await settling;
        expect(settled).toBe(true);
    });

    test('stops waiting for a set-up that never ends, and does not wait when no taps are kept', async () => {
        gate.waitBeforeStart(new Promise(() => {}));
        await gate.settleBeforeStart(60_000);
        gate.holdTapsUntilStarted();
        await gate.settleBeforeStart(20);
        expect(gate.isStarting()).toBe(true);
    });

    test('never starts holding after startup ended', () => {
        gate.finishStartup();
        gate.holdTapsUntilStarted();
        expect(gate.isStarting()).toBe(false);
        expect(listeners.size).toBe(0);
    });
});
