/* global document */
import { afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { MiniEvent, installMiniDom } from './boxes-and-kitties-mini-dom.js';

let page;
let playGrandRoll;

beforeAll(async () => {
    page = installMiniDom();
    ({ playGrandRoll } = await import('../public/scripts/boxes-and-kitties/components/dice-theatre.js'));
});

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
});

const check = (over = {}) => ({
    die: 'd100', rating: 40, modifiers: [{ source: 'band:easy', value: 15 }, { source: 'status:poisoned', value: -5 }],
    target: 50, chance: 50, clamped: false, critTo: 1, failFrom: 100, margin: 8, dice: [42], kept: 0, edge: null, ...over,
});
const ruling = (over = {}) => ({ turn: 6, skill: 'sneak', roll: 42, target: 50, outcome: 'PARTIAL SUCCESS', check: check(), ...over });

function host() {
    const root = document.createElement('div');
    root.id = 'bk-root';
    return page.mount(root);
}

const text = (panel, selector) => panel.querySelector(selector)?.textContent;
const lastFace = die => die.querySelector('.bk-dt-strip').childNodes.at(-1).textContent;

describe('Boxes & Kitties grand roll', () => {
    test('shows the server numbers: rating, chips, target, both dice, the roll, the margin and the stamp', () => {
        const root = host();
        const cues = [];
        const roll = playGrandRoll({ host: root, ruling: ruling(), cue: name => cues.push(name) });
        const { panel } = roll;
        expect(panel.parentNode).toBe(root);
        expect(panel.dataset.bkRoll).toBe('wait');
        expect(panel.getAttribute('aria-label')).toBe('Dice roll');
        expect(text(panel, '.bk-dt-skill')).toBe('Sneak check');
        expect(text(panel, '.bk-dt-rating')).toBe('Rating 40');
        expect(panel.querySelectorAll('.bk-dt-chips li').map(li => li.textContent)).toEqual(['+15 Easy', '-5 Poisoned']);
        expect(text(panel, '.bk-dt-target-line')).toBe('Roll 50 or under');
        expect(text(panel, '.bk-dt-target-n')).toBe('40');
        const dice = panel.querySelectorAll('.bk-dt-die');
        expect(dice.map(d => d.dataset.bkDie)).toEqual(['tens', 'units']);
        expect(lastFace(dice[0])).toBe('40');
        expect(lastFace(dice[1])).toBe('2');
        expect(text(panel, '.bk-dt-total')).toBe('42');
        expect(text(panel, '.bk-dt-margin')).toBe('Under by 8');
        expect(panel.querySelector('.bk-stamp').dataset.bkOutcome).toBe('partial');
        expect(text(panel, '.bk-final')).toBe('This result is final.');
        expect(text(panel, '.bk-dt-skip')).toBe('Skip');
        expect(cues).toEqual([]);
        roll.close();
    });

    test('starts on the next frame, rewinds the dice on the first painted one, then runs landing, stamp and close in order', async () => {
        const root = host();
        const cues = [];
        const roll = playGrandRoll({ host: root, ruling: ruling(), cue: name => cues.push(name) });
        page.runFrames();
        expect(roll.panel.dataset.bkRoll).toBe('go');
        expect(cues).toEqual(['roll-shake']);
        jest.advanceTimersByTime(500);
        expect(cues).toEqual(['roll-shake']);
        const tumble = { currentTime: 95 };
        roll.panel.getAnimations = options => (options?.subtree ? [tumble] : []);
        page.runFrames();
        expect(tumble.currentTime).toBe(0);
        jest.advanceTimersByTime(260);
        expect(text(roll.panel, '.bk-dt-target-n')).toBe('50');
        jest.advanceTimersByTime(940);
        expect(cues).toEqual(['roll-shake', 'roll-land']);
        jest.advanceTimersByTime(200);
        expect(cues).toEqual(['roll-shake', 'roll-land', 'roll-stamp']);
        jest.advanceTimersByTime(2299);
        expect(roll.panel.parentNode).toBe(root);
        jest.advanceTimersByTime(1);
        expect(roll.panel.parentNode).toBe(null);
        await expect(roll.done).resolves.toBe(true);
    });

    test('a tap cuts to the final frame with the outcome cue once; a second tap closes', async () => {
        const root = host();
        const cues = [];
        const roll = playGrandRoll({ host: root, ruling: ruling(), cue: name => cues.push(name) });
        page.runFrames();
        roll.panel.click();
        expect(roll.panel.dataset.bkRoll).toBe('done');
        expect(text(roll.panel, '.bk-dt-target-n')).toBe('50');
        expect(cues).toEqual(['roll-shake', 'roll-stamp']);
        jest.advanceTimersByTime(2000);
        expect(cues).toEqual(['roll-shake', 'roll-stamp']);
        const again = playGrandRoll({ host: root, ruling: ruling(), cue: () => {} });
        again.panel.click();
        again.panel.click();
        expect(again.panel.parentNode).toBe(null);
        await expect(again.done).resolves.toBe(true);
    });

    test('Enter, Space and Escape skip, but typing in a field does not', () => {
        const root = host();
        const roll = playGrandRoll({ host: root, ruling: ruling(), cue: () => {} });
        const field = page.mount(document.createElement('textarea'));
        const typed = new MiniEvent('keydown', { key: ' ' });
        Object.defineProperty(typed, 'target', { value: field });
        document.dispatchEvent(typed);
        expect(roll.panel.dataset.bkRoll).toBe('wait');
        const key = new MiniEvent('keydown', { key: 'Escape' });
        document.dispatchEvent(key);
        expect(key.defaultPrevented).toBe(true);
        expect(roll.panel.dataset.bkRoll).toBe('done');
        document.dispatchEvent(new MiniEvent('keydown', { key: 'Enter' }));
        expect(roll.panel.parentNode).toBe(null);
        expect(document.listenerCount('keydown')).toBe(0);
    });

    test('nothing but a tap or key cuts a roll short, and the hard stop closes after 4.8 seconds', async () => {
        const root = host();
        const roll = playGrandRoll({ host: root, ruling: ruling(), cue: () => {} });
        expect(roll.settle).toBeUndefined();
        jest.advanceTimersByTime(4799);
        expect(roll.panel.parentNode).toBe(root);
        jest.advanceTimersByTime(1);
        expect(roll.panel.parentNode).toBe(null);
        await expect(roll.done).resolves.toBe(true);
    });

    test('Edge rolls a second pair beside the first and rings the kept one', () => {
        const root = host();
        const roll = playGrandRoll({
            host: root,
            ruling: ruling({ roll: 18, check: check({ dice: [71, 18], kept: 1, edge: 'edge', margin: 32 }) }),
            cue: () => {},
        });
        const pairs = roll.panel.querySelectorAll('.bk-dt-pair');
        expect(pairs.map(p => p.dataset.bkKept)).toEqual(['false', 'true']);
        expect(lastFace(pairs[0].querySelector('[data-bk-die="tens"]'))).toBe('70');
        expect(lastFace(pairs[1].querySelector('[data-bk-die="units"]'))).toBe('8');
        expect(text(roll.panel, '.bk-dt-total')).toBe('18');
        expect(roll.panel.querySelectorAll('.bk-dt-chips li').map(li => li.textContent)).toContain('Edge: keep the lower');
        roll.close();
        const setback = playGrandRoll({ host: root, ruling: ruling({ check: check({ dice: [12, 42], kept: 1, edge: 'setback' }) }), cue: () => {} });
        expect(setback.panel.querySelectorAll('.bk-dt-chips li').map(li => li.textContent)).toContain('Setback: keep the higher');
        setback.close();
    });

    test('marks critical rolls and a spent Second Wind', () => {
        const root = host();
        const crit = playGrandRoll({ host: root, ruling: ruling({ outcome: 'CRITICAL SUCCESS', roll: 1, check: check({ dice: [1] }) }), cue: () => {} });
        expect(crit.panel.dataset.bkCrit).toBe('success');
        crit.close();
        const fail = playGrandRoll({
            host: root,
            ruling: ruling({ outcome: 'CRITICAL FAILURE', roll: 100, check: check({ dice: [100], margin: -50 }), effects: [{ type: 'secondwind.spent' }] }),
            cue: () => {},
        });
        expect(fail.panel.dataset.bkCrit).toBe('fail');
        expect(text(fail.panel, '.bk-dt-total')).toBe('100');
        expect(fail.panel.querySelectorAll('.bk-dt-chips li').map(li => li.textContent)).toContain('A Second Wind is spent');
        fail.close();
    });

    test('the compact battle roll skips the rating and holds the outcome stamp for 2300 ms', async () => {
        const root = host();
        const cues = [];
        const roll = playGrandRoll({ host: root, ruling: ruling(), compact: true, cue: name => cues.push(name) });
        expect(roll.panel.dataset.bkCompact).toBe('true');
        expect(roll.panel.querySelector('.bk-dt-rating')).toBe(null);
        expect(text(roll.panel, '.bk-dt-target-n')).toBe('50');
        page.runFrames();
        page.runFrames();
        // Outcome stamp appears at 700 ms; it must stay readable for the same 2300 ms as story rolls.
        jest.advanceTimersByTime(700);
        expect(cues).toContain('roll-stamp');
        expect(roll.panel.parentNode).not.toBe(null);
        jest.advanceTimersByTime(2299);
        expect(roll.panel.parentNode).not.toBe(null);
        jest.advanceTimersByTime(1);
        expect(roll.panel.parentNode).toBe(null);
        await expect(roll.done).resolves.toBe(true);
    });

    test('compact battle roll skip closes after SKIP_HOLD and consecutive rolls both hold cleanly', async () => {
        const root = host();
        const first = playGrandRoll({ host: root, ruling: ruling(), compact: true, cue: () => {} });
        page.runFrames();
        page.runFrames();
        first.skip();
        expect(first.panel.dataset.bkRoll).toBe('done');
        jest.advanceTimersByTime(500);
        await expect(first.done).resolves.toBe(true);

        const secondCues = [];
        const second = playGrandRoll({ host: root, ruling: ruling({ turn: 3, roll: 22 }), compact: true, cue: name => secondCues.push(name) });
        page.runFrames();
        page.runFrames();
        jest.advanceTimersByTime(700);
        expect(secondCues).toContain('roll-stamp');
        expect(second.panel.parentNode).not.toBe(null);
        jest.advanceTimersByTime(2300);
        expect(second.panel.parentNode).toBe(null);
        await expect(second.done).resolves.toBe(true);
    });

    test('opens nothing without a check record', async () => {
        const root = host();
        const before = root.childNodes.length;
        const roll = playGrandRoll({ host: root, ruling: { turn: 2, roll: 40, outcome: 'SUCCESS' } });
        expect(root.childNodes.length).toBe(before);
        await expect(roll.done).resolves.toBe(false);
    });
});
