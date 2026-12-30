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

describe('a notice shortened to two lines', () => {
    test('opens and closes from its words, and always holds all of them', () => {
        const card = storyteller.storytellerNotice({ step: 'opening', reason: 'opening_unkept', detail: 'Sir Hesketh Marr' });
        const words = card.querySelector('.bk-storyteller-notice-text').textContent;
        const more = card.querySelector('.bk-storyteller-notice-more');
        expect(more.getAttribute('aria-label')).toBe('Read the whole notice');
        expect(more.getAttribute('aria-expanded')).toBe('false');
        more.click();
        expect(card.dataset.bkOpen).toBe('');
        expect(more.getAttribute('aria-expanded')).toBe('true');
        more.click();
        expect(card.dataset.bkOpen).toBeUndefined();
        expect(more.getAttribute('aria-expanded')).toBe('false');
        expect(card.querySelector('.bk-storyteller-notice-text').textContent).toBe(words);
    });
});

describe('the action check notice', () => {
    const attempts = [{ attempt: 1, label: 'Judge', ok: false, reason: 'checks_failed' }];
    const words = notice => {
        const card = storyteller.storytellerNotice(notice);
        return [card.querySelector('.bk-storyteller-notice-step')?.textContent, card.querySelector('.bk-storyteller-notice-text > span').textContent];
    };

    test('says the house rules judged the action and keeps what was tried', () => {
        expect(words({ step: 'action', reason: 'checks_failed', route: { attempts } })).toEqual([
            'This action check',
            'The reply did not follow the table rules. Tried: Judge. The house rules judged your action.',
        ]);
    });

    test('keeps the details of a time-out or an error', () => {
        expect(words({ step: 'action', reason: 'timeout', detail: 'no reply in 60 seconds' })[1])
            .toBe(`${storyteller.reasonText('timeout', 'no reply in 60 seconds').replace('the house template told this part', 'the house rules judged your action')}`);
        expect(words({ step: 'action', reason: 'model_error', detail: 'HTTP 429' })[1])
            .toBe('The model returned an error (HTTP 429), so the house rules judged your action.');
        expect(words({ step: 'action', reason: 'empty_reply' })[1]).toMatch(/, so the house rules judged your action\.$/);
    });

    test('a story the house template told still says so', () => {
        expect(words({ step: 'turn', reason: 'checks_failed', route: { attempts } })).toEqual([
            'This turn',
            'The Storyteller reply did not follow the table rules. Tried: Judge. The house template told this part.',
        ]);
        expect(words({ step: 'turn', reason: 'model_error', detail: 'HTTP 429' })[1])
            .toBe('The model returned an error (HTTP 429), so the house template told this part.');
        expect(words({ step: 'turn', reason: 'checks_failed', retry: true, route: { attempts } })[1])
            .toBe('The Storyteller reply did not follow the table rules. Tried: Judge. Your roll stands.');
    });
});
