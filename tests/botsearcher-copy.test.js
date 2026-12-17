/* global globalThis */
import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import { searchErrorMessage } from '../public/scripts/extensions/third-party/Neconyan-BotSearcher/client/copy.js';

describe('BotSearcher searchErrorMessage', () => {
    const prevSillyTavern = Object.getOwnPropertyDescriptor(globalThis, 'SillyTavern');
    let translations;

    beforeEach(() => {
        translations = {};
        Object.defineProperty(globalThis, 'SillyTavern', {
            configurable: true,
            value: {
                getContext: () => ({
                    translate: (text) => translations[text] ?? text,
                }),
            },
        });
    });

    afterEach(() => {
        if (prevSillyTavern) {
            Object.defineProperty(globalThis, 'SillyTavern', prevSillyTavern);
        } else {
            delete globalThis.SillyTavern;
        }
    });

    test.each([
        'source_down',
        'timeout',
        'source_busy',
        'http_error',
        'unknown_error',
    ])('returns merged unreachable copy for %s when merged is true', (code) => {
        expect(searchErrorMessage({ code }, 'all sources', { merged: true }))
            .toBe('None of the card sites could be reached.');
    });

    test('uses host translation for merged unreachable copy when available', () => {
        translations['None of the card sites could be reached.'] = 'Keine der Kartenseiten konnte erreicht werden.';
        expect(searchErrorMessage({ code: 'source_down' }, 'all sources', { merged: true }))
            .toBe('Keine der Kartenseiten konnte erreicht werden.');
    });

    test('keeps rate_limited and account_profile_required specific even when merged is true', () => {
        expect(searchErrorMessage({ code: 'rate_limited' }, 'all sources', { merged: true }))
            .toBe('Too many searches. Wait a moment and try again.');
        expect(searchErrorMessage({ code: 'account_profile_required' }, 'all sources', { merged: true }))
            .toBe('Select a Neconyan profile before using source accounts.');
    });

    test('keeps single-source source_down error unchanged', () => {
        expect(searchErrorMessage({ code: 'source_down' }, 'Chub'))
            .toBe('Chub is not responding.');
        expect(searchErrorMessage({ code: 'source_down' }, 'Chub', { merged: false }))
            .toBe('Chub is not responding.');
    });
});
