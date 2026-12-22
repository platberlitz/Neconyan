import { describe, expect, test } from '@jest/globals';
import { clampPhoneSpriteSize, getPhoneSpriteSide, sizeFromDrag } from '../public/scripts/extensions/expressions/phone-sprite-resize.js';

describe('phone sprite size', () => {
    test('missing or broken values read as the default', () => {
        for (const value of [undefined, null, '', 'big', NaN]) expect(clampPhoneSpriteSize(value)).toBe(28);
        expect(getPhoneSpriteSide(undefined)).toBe('left');
        expect(getPhoneSpriteSide('right')).toBe('right');
    });
    test('stays between 16 and 45 percent and leaves room for the text', () => {
        expect(clampPhoneSpriteSize(2)).toBe(16);
        expect(clampPhoneSpriteSize(90, 393)).toBe(45);
        const narrow = clampPhoneSpriteSize(45, 240);
        expect(240 * (1 - narrow / 100) - 12).toBeGreaterThanOrEqual(140);
    });
    test('dragging towards the text grows the picture on either side', () => {
        expect(sizeFromDrag(28, 39.3, 393, 'left')).toBe(38);
        expect(sizeFromDrag(28, -39.3, 393, 'right')).toBe(38);
        expect(sizeFromDrag(28, -300, 393, 'left')).toBe(16);
        expect(sizeFromDrag(28, 10, 0, 'left')).toBe(28);
    });
});
