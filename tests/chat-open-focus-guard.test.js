import { readFileSync } from 'node:fs';
import { jest } from '@jest/globals';

function fakeTarget() {
    const listeners = new Map();
    return {
        listeners,
        addEventListener(type, listener, options) {
            listeners.set(type, { listener, options });
        },
        input(type) {
            listeners.get(type)?.listener();
        },
    };
}

// One watcher serves the whole page, so each case loads the module afresh.
async function loadGuard() {
    jest.resetModules();
    return import('../public/scripts/chat-open-focus-guard.js');
}

describe('chat open composer focus guard', () => {
    test('counts key, touch, pointer and wheel input from the capture phase', async () => {
        const { stampChatOpenFocus } = await loadGuard();
        const target = fakeTarget();
        stampChatOpenFocus(target);
        expect([...target.listeners.keys()]).toEqual(['pointerdown', 'touchstart', 'keydown', 'wheel']);
        for (const { options } of target.listeners.values()) expect(options).toEqual({ capture: true, passive: true });
    });

    test('sees input given after the stamp', async () => {
        const { hasReaderInputSince, stampChatOpenFocus } = await loadGuard();
        const target = fakeTarget();
        stampChatOpenFocus(target);
        const stamp = stampChatOpenFocus(target);
        expect(hasReaderInputSince(stamp)).toBe(false);
        target.input('pointerdown');
        expect(hasReaderInputSince(stamp)).toBe(true);
    });

    test('ignores input given before the chat finished loading', async () => {
        const { hasReaderInputSince, stampChatOpenFocus } = await loadGuard();
        const target = fakeTarget();
        stampChatOpenFocus(target);
        target.input('touchstart');
        target.input('keydown');
        target.input('wheel');
        expect(hasReaderInputSince(stampChatOpenFocus(target))).toBe(false);
    });

    test('each chat load is judged against its own stamp', async () => {
        const { hasReaderInputSince, stampChatOpenFocus } = await loadGuard();
        const target = fakeTarget();
        stampChatOpenFocus(target);
        const first = stampChatOpenFocus(target);
        target.input('pointerdown');
        expect(hasReaderInputSince(first)).toBe(true);
        expect(hasReaderInputSince(stampChatOpenFocus(target))).toBe(false);
    });

    test('the core script consults the guard before the deferred composer click', () => {
        const script = readFileSync(new URL('../public/script.js', import.meta.url), 'utf8');
        expect(script).toContain('import { hasReaderInputSince, stampChatOpenFocus } from \'./scripts/chat-open-focus-guard.js\';');
        const load = script.slice(script.indexOf('export async function getChat('), script.indexOf('async function getChatResult('));
        expect(load.indexOf('const focusStamp = stampChatOpenFocus();')).toBeLessThan(load.indexOf('delay(debounce_timeout.short)'));
        const deferred = load.slice(load.indexOf('delay(debounce_timeout.short)'));
        expect(deferred.indexOf('hasReaderInputSince(focusStamp)')).toBeLessThan(deferred.indexOf('trigger(\'click\')'));
    });
});
