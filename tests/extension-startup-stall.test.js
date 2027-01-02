import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

import { waitForExtensionActivations } from '../public/scripts/extension-boot-lifecycle/index.js';

function pendingActivation() {
    let finish;
    let fail;
    const promise = new Promise((resolve, reject) => {
        finish = resolve;
        fail = reject;
    });
    return { promise, finish, fail };
}

function watch(waiting, options) {
    const state = { missing: null };
    waitForExtensionActivations(waiting, options).then(missing => { state.missing = missing; });
    return state;
}

describe('waiting for extensions that do not answer', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    test('ends at once when there is nothing to wait for', async () => {
        await expect(waitForExtensionActivations(new Map())).resolves.toEqual([]);
        expect(jest.getTimerCount()).toBe(0);
    });

    test('ends when every extension has finished or failed', async () => {
        const first = pendingActivation();
        const second = pendingActivation();
        const state = watch(new Map([['first', first.promise], ['second', second.promise]]));

        first.finish();
        await jest.advanceTimersByTimeAsync(0);
        expect(state.missing).toBeNull();

        second.fail(new Error('broken'));
        await jest.advanceTimersByTimeAsync(0);
        expect(state.missing).toEqual([]);
        expect(jest.getTimerCount()).toBe(0);
    });

    test('names the extension that never answers', async () => {
        const good = pendingActivation();
        const state = watch(new Map([['good', good.promise], ['hung', new Promise(() => {})]]), { quietSeconds: 5 });

        good.finish();
        await jest.advanceTimersByTimeAsync(4000);
        expect(state.missing).toBeNull();
        await jest.advanceTimersByTimeAsync(1000);
        expect(state.missing).toEqual(['hung']);
        expect(jest.getTimerCount()).toBe(0);
    });

    test('keeps waiting while other extensions still finish', async () => {
        const other = pendingActivation();
        const wanted = pendingActivation();
        const state = watch(new Map([['wanted', wanted.promise]]), { progress: [other.promise, wanted.promise], quietSeconds: 5 });

        await jest.advanceTimersByTimeAsync(4000);
        other.finish();
        await jest.advanceTimersByTimeAsync(4000);
        expect(state.missing).toBeNull();

        wanted.finish();
        await jest.advanceTimersByTimeAsync(0);
        expect(state.missing).toEqual([]);
    });
});
