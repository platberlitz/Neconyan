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
    let sendButton;
    const keepMessage = (getPlace = () => 'chat A') => gate.holdSend('send_but', 'send_textarea', getPlace);
    const settle = () => new Promise(resolve => setTimeout(resolve, 5));
    const saved = {};

    const send = (type, target, { isTrusted = true, key } = {}) => {
        const event = { target, isTrusted, key, preventDefault: jest.fn(), stopImmediatePropagation: jest.fn() };
        listeners.get(type)?.(event);
        return event;
    };

    beforeEach(async () => {
        listeners = new Map();
        for (const name of ['window', 'document', 'Element', 'HTMLElement']) saved[name] = globalThis[name];
        globalThis.window = {
            addEventListener: (type, listener) => listeners.set(type, listener),
            removeEventListener: type => listeners.delete(type),
        };
        sendButton = new FakeElement(['#send_but']);
        globalThis.document = { getElementById: () => sendButton };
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

    test('keeps a message while a late extension loads, names it, and sends once it has arrived', async () => {
        let arrive;
        const shown = jest.fn();
        gate.onStartupWaiting(shown);
        gate.holdTapsUntilStarted();
        expect(keepMessage()).toBe(true);
        expect(shown).toHaveBeenLastCalledWith({ send: true, reply: false, started: false, names: [] });
        gate.waitBeforeStart(new Promise(resolve => { arrive = resolve; }), 'Late Hook', { late: true });
        await gate.settleBeforeStart(60_000);
        gate.finishStartup();
        expect(sendButton.click).not.toHaveBeenCalled();
        expect(sendButton.attributes.get('data-startup-waiting')).toBe('true');
        expect(shown).toHaveBeenLastCalledWith({ send: true, reply: false, started: true, names: ['Late Hook'] });
        expect(keepMessage()).toBe(true);
        arrive();
        await settle();
        expect(sendButton.click).toHaveBeenCalledTimes(1);
        expect(shown).toHaveBeenLastCalledWith(null);
        expect(keepMessage()).toBe(false);
    });

    test('sends without a late extension only when the person says so', () => {
        gate.holdTapsUntilStarted();
        gate.waitBeforeStart(new Promise(() => {}), 'Late Hook', { late: true });
        keepMessage();
        gate.sendHeldNow();
        expect(sendButton.click).not.toHaveBeenCalled();
        gate.finishStartup();
        expect(sendButton.click).not.toHaveBeenCalled();
        gate.sendHeldNow();
        expect(sendButton.click).toHaveBeenCalledTimes(1);
        expect(keepMessage()).toBe(false);
    });

    test('a tap does not wait for a late extension', () => {
        const row = new FakeElement(['button']);
        gate.holdTapsUntilStarted();
        gate.waitBeforeStart(new Promise(() => {}), 'Late Hook', { late: true });
        send('click', row);
        gate.finishStartup();
        expect(row.click).toHaveBeenCalledTimes(1);
    });

    test('does not send a kept message in another chat, or one that is being changed', async () => {
        let place = 'chat A';
        gate.holdTapsUntilStarted();
        keepMessage(() => place);
        place = 'chat B';
        gate.finishStartup();
        expect(sendButton.click).not.toHaveBeenCalled();

        let arrive;
        gate.waitBeforeStart(new Promise(resolve => { arrive = resolve; }), 'Late Hook');
        expect(keepMessage()).toBe(true);
        listeners.get('input')({ isTrusted: true, target: { id: 'send_textarea' } });
        expect(sendButton.attributes.size).toBe(0);
        arrive();
        await settle();
        expect(sendButton.click).not.toHaveBeenCalled();
    });

    describe('a reply asked for while an extension is still loading', () => {
        let arrive;
        let place;
        const ask = options => {
            const answers = [];
            const asked = gate.mayStartReply(() => place, options);
            if (asked === true) answers.push('at once');
            else void asked.then(answer => answers.push(answer));
            return answers;
        };
        const loadSlowly = options => gate.waitBeforeStart(new Promise(resolve => { arrive = resolve; }), 'Slow', options);

        beforeEach(() => {
            place = 'chat A';
            gate.finishStartup();
        });

        test('starts at once when nothing is loading', () => {
            const shown = jest.fn();
            gate.onStartupWaiting(shown);
            expect(ask()).toEqual(['at once']);
            expect(shown).not.toHaveBeenCalled();
        });

        test('waits, shows what it waits for and starts once', async () => {
            const shown = jest.fn();
            gate.onStartupWaiting(shown);
            loadSlowly();
            const answers = ask();
            await settle();
            expect(answers).toEqual([]);
            expect(shown).toHaveBeenLastCalledWith({ send: false, reply: true, started: true, names: ['Slow'] });
            arrive();
            await settle();
            expect(answers).toEqual([true]);
            expect(shown).toHaveBeenLastCalledWith(null);
        });

        test('starts only once when the person does not wait and the extension then arrives', async () => {
            loadSlowly();
            const answers = ask();
            gate.sendHeldNow();
            await settle();
            arrive();
            await settle();
            expect(answers).toEqual([true]);
            expect(sendButton.click).not.toHaveBeenCalled();
        });

        test('a message sent anyway is not sent again when the extension arrives', async () => {
            loadSlowly();
            expect(keepMessage()).toBe(true);
            gate.sendHeldNow();
            expect(keepMessage()).toBe(false);
            arrive();
            await settle();
            expect(sendButton.click).toHaveBeenCalledTimes(1);
        });

        test('is given up when cancelled, stopped, replaced or in another chat', async () => {
            loadSlowly();
            const cancelled = ask();
            gate.cancelHeldReply();
            const stop = new AbortController();
            const stopped = ask({ signal: stop.signal });
            stop.abort();
            const replaced = ask();
            const moved = ask();
            place = 'chat B';
            arrive();
            await settle();
            expect([cancelled, stopped, replaced, moved]).toEqual([[false], [false], [false], [false]]);
        });

        test('an automatic reply never replaces a message that is kept', async () => {
            loadSlowly();
            keepMessage();
            const answers = ask({ automatic: true });
            await settle();
            expect(answers).toEqual([false]);
            arrive();
            await settle();
            expect(sendButton.click).toHaveBeenCalledTimes(1);
        });

        test('an extension does not wait for its own set-up', async () => {
            // This file stands in for the extension, because its path is in the caller's stack.
            loadSlowly({ folder: 'startup-gate.test.js' });
            expect(ask()).toEqual(['at once']);
            arrive();
        });
    });
});
