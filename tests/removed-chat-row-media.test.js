import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, test } from '@jest/globals';

const source = readFileSync(path.resolve(process.cwd(), '../public/script.js'), 'utf8');

function cut(from, to) {
    const start = source.indexOf(from);
    const end = source.indexOf(to, start);
    if (start === -1 || end === -1) throw new Error(`Could not find ${from}`);
    return source.slice(start, end + to.length);
}

function createHarness() {
    let now = 1000;
    let nextId = 1;
    const timers = new Map();
    const context = {
        performance: { now: () => now },
        setTimeout: (fn, ms) => {
            timers.set(nextId, { fn, at: now + ms });
            return nextId++;
        },
        clearTimeout: id => timers.delete(id),
    };
    vm.runInNewContext([
        cut('const REMOVED_CHAT_ROW_MEDIA_MS', '\n'),
        cut('let removedChatRowMedia =', '\n'),
        cut('function setRemovedChatRowMedia(', '\n}\n'),
        cut('function getRemovedChatRowMedia(', '\n}\n'),
        'globalThis.api = { set: setRemovedChatRowMedia, get: getRemovedChatRowMedia, held: () => removedChatRowMedia.pool };',
    ].join('\n'), context);
    return {
        ...context.api,
        timers,
        advance(ms, { asleep = false } = {}) {
            now += ms;
            if (asleep) return;
            for (const [id, timer] of [...timers]) {
                if (timer.at > now) continue;
                timers.delete(id);
                timer.fn();
            }
        },
    };
}

const pictures = name => new Map([[name, [{}]]]);

describe('pictures kept from rows a redraw removed', () => {
    test('are let go after five seconds, even when no message asks for one', () => {
        const media = createHarness();
        const pool = pictures('a');
        media.set(pool);
        media.advance(4999);
        expect(media.get()).toBe(pool);
        media.advance(1);
        expect(media.held()).toBeNull();
        expect(media.timers.size).toBe(0);
    });

    test('a second redraw gets its own full five seconds', () => {
        const media = createHarness();
        media.set(pictures('a'));
        media.advance(4990);
        const pool = pictures('b');
        media.set(pool);
        media.advance(100);
        expect(media.get()).toBe(pool);
        media.advance(4900);
        expect(media.held()).toBeNull();
    });

    test('are not reused when a sleeping tab wakes before its timer runs', () => {
        const media = createHarness();
        media.set(pictures('a'));
        media.advance(60_000, { asleep: true });
        expect(media.get()).toBeNull();
        expect(media.timers.size).toBe(0);
    });

    test('a redraw without pictures starts no timer', () => {
        const media = createHarness();
        media.set(new Map());
        expect(media.timers.size).toBe(0);
    });
});
