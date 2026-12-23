import { beforeAll, describe, expect, test } from '@jest/globals';
import { installMiniDom } from './boxes-and-kitties-mini-dom.js';

// A campaign build's kept opening that left out a main character (milestone M8): the table says so in
// plain words, naming who was left out exactly as written, in the usual storyteller notice.

let storyteller;

beforeAll(async () => {
    installMiniDom();
    storyteller = await import('../public/scripts/boxes-and-kitties/components/storyteller.js');
});

describe('the kept opening notice', () => {
    test('names who the kept opening left out', () => {
        expect(storyteller.reasonText('opening_unkept', 'Sir Hesketh Marr', false, 'opening'))
            .toBe('Your kept opening left out Sir Hesketh Marr, so the Game Master wrote a new one.');
        expect(storyteller.reasonText('opening_unkept', 'Mira Vale and Sir Hesketh Marr', false, 'opening'))
            .toBe('Your kept opening left out Mira Vale and Sir Hesketh Marr, so the Game Master wrote a new one.');
    });

    test('shows as a storyteller notice with no step heading before the sentence', () => {
        const card = storyteller.storytellerNotice({ step: 'opening', reason: 'opening_unkept', detail: 'Sir Hesketh Marr' });
        expect(card.dataset.bkNotice).toBe('opening_unkept');
        expect(card.getAttribute('role')).toBe('status');
        expect(card.querySelector('.bk-storyteller-notice-step')).toBeNull();
        expect(card.querySelector('.bk-storyteller-notice-text').textContent)
            .toBe('Your kept opening left out Sir Hesketh Marr, so the Game Master wrote a new one.');
    });
});
