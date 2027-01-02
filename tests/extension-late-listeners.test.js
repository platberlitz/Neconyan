import { describe, expect, test } from '@jest/globals';

import { EventEmitter } from '../public/lib/eventemitter.js';
import { watchLateListeners } from '../public/scripts/extension-boot-lifecycle/late-listeners.js';

// Code in this file stands for the late extension.
const LATE = '/extension-late-listeners.test.js';
const OTHER = '/extensions/third-party/other/';

describe('chat listeners of an extension that arrives late', () => {
    test('are told apart from listeners that others add meanwhile', () => {
        const emitter = new EventEmitter();
        const before = () => {};
        const own = () => {};
        const first = () => {};
        emitter.on('chat', before);
        const take = watchLateListeners(emitter, 'chat', [LATE, OTHER]);

        emitter.on('chat', own);
        emitter.makeFirst('chat', first);
        emitter.on('message', () => {});

        expect(take(OTHER)).toEqual([]);
        expect(take(LATE)).toEqual([own, first]);
        expect(emitter.events.chat).toEqual([first, before, own]);
    });

    test('are left out once removed or once the extension has arrived', () => {
        const emitter = new EventEmitter();
        const removed = () => {};
        const take = watchLateListeners(emitter, 'chat', [LATE]);
        emitter.on('chat', removed);
        emitter.removeListener('chat', removed);

        expect(take(LATE)).toEqual([]);
        emitter.on('chat', () => {});
        expect(take(LATE)).toEqual([]);
    });
});
