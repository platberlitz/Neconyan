import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';

import { FACE_COUNT, diceDigits, dicePath, tensFace } from '../public/scripts/boxes-and-kitties/shared/dice-path.js';
import { chipText, marginLine, modifierLabel, rollFace, targetLine } from '../public/scripts/boxes-and-kitties/shared/check-labels.js';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');

describe('Boxes & Kitties dice path', () => {
    test('reads every roll from 1 to 100 as a tens die and a units die', () => {
        for (let roll = 1; roll <= 100; roll++) {
            const { tens, units } = diceDigits(roll);
            const shown = Number(`${tens}${units}`) || 100;
            expect(shown).toBe(roll);
            expect(tens).toBeGreaterThanOrEqual(0);
            expect(tens).toBeLessThanOrEqual(9);
        }
        expect(diceDigits(100)).toEqual({ tens: 0, units: 0 });
        expect(diceDigits(7)).toEqual({ tens: 0, units: 7 });
        expect(tensFace(0)).toBe('00');
        expect(tensFace(4)).toBe('40');
    });

    test('always lands on the real roll, after a different face, the same way every time', () => {
        for (let turn = 1; turn <= 40; turn++) {
            for (const roll of [1, 2, 9, 10, 42, 57, 90, 99, 100]) {
                const path = dicePath(turn, roll);
                const { tens, units } = diceDigits(roll);
                expect(path.faces).toHaveLength(FACE_COUNT);
                expect(path.faces.at(-1)).toEqual([tens, units]);
                const [beforeT, beforeU] = path.faces.at(-2);
                expect(beforeT).not.toBe(tens);
                expect(beforeU).not.toBe(units);
                for (const [t, u] of path.faces) {
                    expect(Number.isInteger(t) && t >= 0 && t <= 9).toBe(true);
                    expect(Number.isInteger(u) && u >= 0 && u <= 9).toBe(true);
                }
                expect(path.spinA).toBeGreaterThanOrEqual(540);
                expect(path.spinA).toBeLessThanOrEqual(900);
                expect(path.spinB).toBeLessThanOrEqual(-540);
                expect(path.spinB).toBeGreaterThanOrEqual(-900);
                expect(Math.abs(path.driftX)).toBeLessThanOrEqual(12);
                expect(Math.abs(path.driftY)).toBeLessThanOrEqual(8);
                expect(dicePath(turn, roll)).toEqual(path);
            }
        }
        expect(dicePath(3, 42)).not.toEqual(dicePath(4, 42));
    });

    test('never draws on chance: no Math.random and no clock in the path or the theatre', () => {
        for (const file of ['shared/dice-path.js', 'components/dice-theatre.js', 'shared/check-labels.js']) {
            const src = read(`../public/scripts/boxes-and-kitties/${file}`);
            expect(src).not.toMatch(/Math\.random|Date\.now|performance\.now/);
        }
    });
});

describe('Boxes & Kitties check labels', () => {
    test('names every modifier the server can send', () => {
        expect(modifierLabel('band:easy')).toBe('Easy');
        expect(modifierLabel('tier:alley-cat')).toMatch(/\S/);
        expect(modifierLabel('status:poisoned')).toBe('Poisoned');
        expect(modifierLabel('against:marked')).toBe('Foe marked');
        expect(modifierLabel('item:tonic-1', { items: { 'tonic-1': 'Salt tonic' } })).toBe('Salt tonic');
        expect(modifierLabel('item:gone')).toBe('Item');
        expect(modifierLabel('assist')).toBe('Assist');
        expect(modifierLabel('callout:penalty')).toBe('Call-out');
        expect(modifierLabel('cap:situational')).toBe('Bonus cap');
        expect(modifierLabel('ship-systems')).toBe('Ship Systems');
    });

    test('writes chips, the target line and the margin the way the panel reads them', () => {
        expect(chipText({ source: 'band:easy', value: 15 })).toBe('+15 Easy');
        expect(chipText({ source: 'status:poisoned', value: -5 })).toBe('-5 Poisoned');
        expect(targetLine({ target: 57 })).toBe('Roll 57 or under');
        expect(marginLine({ margin: 15 })).toBe('Under by 15');
        expect(marginLine({ margin: 0 })).toBe('Right on the target');
        expect(marginLine({ margin: -8 })).toBe('Over by 8');
        expect(rollFace(7)).toBe('07');
        expect(rollFace(100)).toBe('100');
    });
});
