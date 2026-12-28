import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, jest, test } from '@jest/globals';

const scriptSource = readFileSync(path.resolve(process.cwd(), '../public/script.js'), 'utf8');

function extractFunction(name) {
    const start = scriptSource.search(new RegExp(`\\n(export )?function ${name}\\(`));
    const end = scriptSource.indexOf('\n}\n', start);
    if (start === -1 || end === -1) throw new Error(`Could not find ${name}`);
    return scriptSource.slice(start, end + 3).replace('export function', 'function');
}

function createClassList() {
    const names = new Set();
    return {
        contains: name => names.has(name),
        toggle: (name, enabled) => { enabled ? names.add(name) : names.delete(name); },
        list: () => [...names].sort(),
    };
}

function createHarness() {
    const chat = [
        { is_user: false, swipes: ['a', 'b'], swipe_id: 1 },
        { is_user: true },
        { is_user: false, swipes: ['a', 'b', 'c'], swipe_id: 0 },
    ];
    const rows = chat.map((_, id) => {
        const attributes = {};
        const picker = { style: { display: 'none' } };
        const remove = { classList: createClassList(), inert: false, getAttribute: name => attributes[name] ?? null, setAttribute: (name, value) => { attributes[name] = value; } };
        return {
            classList: createClassList(),
            picker,
            remove,
            getAttribute: () => String(id),
            querySelectorAll: selector => selector === '.mes_swipe_picker' ? [picker] : [remove],
        };
    });
    const children = {
        each: fn => rows.forEach((row, index) => fn(index, row)),
        first: () => ({ attr: () => '0' }),
    };
    const state = { allowed: true };
    const context = {
        chat,
        document: { body: { classList: createClassList() } },
        chatElement: { children: () => children },
        $: element => element,
        OVERSWIPE_BEHAVIOR: { REGENERATE: 1, EDIT_GENERATE: 2, PRISTINE_GREETING: 3 },
        getOverswipeBehavior: () => 1,
        isSwipingAllowed: () => state.allowed,
        isDeleteAddSwipeApplicable: id => id === 2,
        isMessageSwipeable: id => !chat[id].is_user,
        canOpenSwipePickerForMessage: id => (chat[id].swipes?.length ?? 0) > 1,
        isChatScrollInMotion: () => false,
        swipeChromeRestoreChangesRowHeights: () => false,
        scheduleSwipeChromeRestore: jest.fn(),
        updateSwipeCounter: jest.fn(),
        changeChatChromeForReader: jest.fn(mutate => mutate()),
    };
    vm.runInNewContext(`${extractFunction('refreshSwipeButtons')}${extractFunction('collectSwipeButtonChanges')}
        globalThis.refresh = refreshSwipeButtons;`, context);
    return { context, chat, rows, state, refresh: context.refresh, guard: context.changeChatChromeForReader };
}

describe('refreshing the swipe controls', () => {
    test('brings every row up to date inside the change that keeps the reader\'s place', () => {
        const { rows, refresh, guard } = createHarness();
        guard.mockImplementation(mutate => {
            // Nothing may be written before the reader's place is remembered.
            expect(rows.map(row => row.classList.list())).toEqual([[], [], []]);
            return mutate();
        });
        refresh();
        expect(guard).toHaveBeenCalledTimes(1);
        expect(rows.map(row => row.classList.list())).toEqual([['fade', 'last_swipe', 'swipes_visible'], ['fade'], ['fade', 'swipes_visible']]);
        expect(rows.map(row => row.picker.style.display)).toEqual(['', 'none', '']);
        expect(rows.map(row => row.remove.classList.list())).toEqual([['displayNone'], ['displayNone'], []]);
        expect(rows.every(row => row.remove.getAttribute('aria-disabled') === 'false' && row.remove.inert === false)).toBe(true);
    });

    test('measures nothing when every control is already right', () => {
        const { refresh, guard } = createHarness();
        refresh();
        guard.mockClear();
        refresh();
        refresh();
        expect(guard).not.toHaveBeenCalled();
    });

    test('still keeps the reader\'s place for every real change', () => {
        const { context, chat, rows, state, refresh, guard } = createHarness();
        refresh();
        guard.mockClear();

        chat[2].swipe_id = 2;
        refresh();
        expect(guard).toHaveBeenCalledTimes(1);
        expect(rows[2].classList.contains('last_swipe')).toBe(true);

        state.allowed = false;
        refresh();
        expect(guard).toHaveBeenCalledTimes(2);
        expect(context.document.body.classList.contains('hideAllSwipeButtons')).toBe(true);
        expect(rows[2].remove.inert).toBe(true);

        state.allowed = true;
        refresh();
        expect(guard).toHaveBeenCalledTimes(3);
        expect(context.document.body.classList.contains('hideAllSwipeButtons')).toBe(false);
        expect(rows[2].remove.inert).toBe(false);

        // Asking for the counters always updates them.
        refresh(true);
        expect(guard).toHaveBeenCalledTimes(4);
        expect(context.updateSwipeCounter).toHaveBeenCalledTimes(2);
    });
});
