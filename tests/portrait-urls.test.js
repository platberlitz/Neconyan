import { describe, expect, test } from '@jest/globals';
import { bindPortraitUrls } from '../public/scripts/portrait-urls.js';

describe('tracker portrait character identity', () => {
    const character = { name: 'Miso', avatar: 'Miso1.png' };
    const html = '<span style="background:url(&quot;/thumbnail/portrait?name=Miso&amp;char=Miso&quot;)"></span>';

    test('updates saved tracker output when switching between same-named cards', () => {
        const first = bindPortraitUrls(html, character);
        expect(first).toContain('?name=Miso&amp;char=Miso&amp;avatar=Miso1.png');
        const second = bindPortraitUrls(first, { ...character, avatar: 'Miso2.png' });
        expect(second).toContain('?name=Miso&amp;char=Miso&amp;avatar=Miso2.png');
        expect(second).not.toContain('Miso1.png');
        expect(bindPortraitUrls(first, character)).toBe(first);
    });

    test('preserves the requested person and safely encodes the current name and filename', () => {
        const result = bindPortraitUrls('<img src="/thumbnail/portrait?name=Alex&amp;preset=mobile">', {
            name: 'Miso & "Friends"', avatar: 'Miso & "Friends" #2.png',
        });
        const url = new URL(result.match(/src="([^"]+)"/)[1].replaceAll('&amp;', '&'), 'http://localhost');
        expect(Object.fromEntries(url.searchParams)).toEqual({
            name: 'Alex', preset: 'mobile', char: 'Miso & "Friends"', avatar: 'Miso & "Friends" #2.png',
        });
        expect(result).toContain('%22Friends%22');
    });

    test('only changes quoted local portrait URLs when a current card exists', () => {
        for (const card of [undefined, {}, { name: 'Miso' }, { name: 'Miso', avatar: 'none' }]) {
            expect(bindPortraitUrls(html, card)).toBe(html);
        }
        const untouched = '<img src="https://example.com/thumbnail/portrait?name=Miso"><img src="/thumbnail?type=avatar&file=Miso.png">';
        expect(bindPortraitUrls(untouched, character)).toBe(untouched);
        expect(bindPortraitUrls('url(\'/thumbnail/portrait?name=Miso\')', character)).toContain('avatar=Miso1.png');
    });
});

describe('tracker portraits and the optional {{char}} name', () => {
    const songbird = { name: 'The Songbird', avatar: 'The Songbird.png', data: { nickname: 'Mira' } };
    const portrait = (name, extra = '') => `<span style="background:url(&quot;/thumbnail/portrait?name=${name}&amp;char={{char}}${extra}&quot;)"></span>`;
    const params = html => Object.fromEntries(new URL(html.match(/\/thumbnail\/portrait\?.+?(?=&quot;)/)[0].replaceAll('&amp;', '&'), 'http://localhost').searchParams);

    test('adds the {{char}} name beside the Display name of the open card', () => {
        const first = bindPortraitUrls(portrait('Mira'), songbird);
        expect(first).toContain('?name=Mira&amp;char=The+Songbird&amp;avatar=The+Songbird.png&amp;nickname=Mira');
        expect(bindPortraitUrls(first, songbird)).toBe(first);
        // The entry may be written with the Display name as well as the {{char}} name.
        expect(bindPortraitUrls(portrait('The Songbird'), songbird)).toContain('nickname=Mira');
        expect(bindPortraitUrls(portrait('mira'), songbird)).toContain('char=The+Songbird');
    });

    test('omits the nickname when the card has none or it repeats the Display name', () => {
        expect(bindPortraitUrls(portrait('Miso'), { name: 'Miso', avatar: 'Miso1.png', data: { nickname: 'miso' } })).not.toContain('nickname');
        expect(bindPortraitUrls(portrait('Miso'), { name: 'Miso', avatar: 'Miso1.png', data: { nickname: '  ' } })).not.toContain('nickname');
        expect(bindPortraitUrls(portrait('Miso'), { name: 'Miso', avatar: 'Miso1.png' })).not.toContain('nickname');
    });

    test('binds an entry naming another single card to that card', () => {
        const library = [{ name: 'Miso', avatar: 'Miso1.png' }, songbird, { name: 'Alex', avatar: 'none' }, { name: 'Unbound' }];
        const result = bindPortraitUrls(portrait('Mira'), library[0], library);
        expect(params(result)).toEqual({ name: 'Mira', char: 'The Songbird', avatar: 'The Songbird.png', nickname: 'Mira' });
        expect(bindPortraitUrls(portrait('The Songbird'), library[0], library)).toContain('avatar=The+Songbird.png');
        // Without a library the open card still answers, as before.
        expect(bindPortraitUrls(portrait('Mira'), library[0])).toContain('char=Miso&amp;avatar=Miso1.png');
    });

    test('keeps the open card for entries it answers to, even when another card shares the name', () => {
        const library = [{ name: 'Mira', avatar: 'Mira.png' }, songbird];
        expect(params(bindPortraitUrls(portrait('Mira'), songbird, library))).toEqual({ name: 'Mira', char: 'The Songbird', avatar: 'The Songbird.png', nickname: 'Mira' });
        expect(params(bindPortraitUrls(portrait('Mira', '&amp;preset=mobile'), library[0], library))).toEqual({ name: 'Mira', preset: 'mobile', char: 'Mira', avatar: 'Mira.png' });
    });

    test('lets the open card answer a word-match before another card with that exact name', () => {
        const mira = { name: 'Mira', avatar: 'Mira.png' };
        const open = { name: 'Mira Lee (Singer)', avatar: 'Mira Lee.png' };
        // The entry "Mira" is whole words within the open Display name, so the open card keeps its portrait.
        expect(params(bindPortraitUrls(portrait('Mira'), open, [mira, songbird]))).toEqual({ name: 'Mira', char: 'Mira Lee (Singer)', avatar: 'Mira Lee.png' });
        // The same for a word-match on the open card's {{char}} name.
        const singer = { name: 'Divine Primadonna', avatar: 'Primadonna.png', data: { nickname: 'Mira Lee' } };
        expect(params(bindPortraitUrls(portrait('Mira'), singer, [mira, songbird]))).toEqual({ name: 'Mira', char: 'Divine Primadonna', avatar: 'Primadonna.png', nickname: 'Mira Lee' });
        // A part-word is not a match, so the card actually called Mira takes the entry over open "Mirabel".
        expect(params(bindPortraitUrls(portrait('Mira'), { name: 'Mirabel', avatar: 'Mirabel.png' }, [mira]))).toEqual({ name: 'Mira', char: 'Mira', avatar: 'Mira.png' });
        // The other way round, the longer written name does not belong to the open card.
        expect(params(bindPortraitUrls(portrait('Mira Lee'), mira, [{ name: 'Mira Lee', avatar: 'Mira Lee.png' }]))).toEqual({ name: 'Mira Lee', char: 'Mira Lee', avatar: 'Mira Lee.png' });
    });

    test('ranks a Display name match above a {{char}} name match', () => {
        const library = [songbird, { name: 'Mira', avatar: 'Mira.png' }];
        expect(params(bindPortraitUrls(portrait('Mira'), undefined, library))).toEqual({ name: 'Mira', char: 'Mira', avatar: 'Mira.png' });
    });

    test('leaves duplicates unresolved instead of picking one of them', () => {
        const twins = [{ name: 'Mira', avatar: 'Mira.png' }, { name: 'Mira', avatar: 'Mira2.png' }, songbird];
        const miras = [{ name: 'Kris', avatar: 'Kris.png', data: { nickname: 'Mira' } }, songbird];
        const open = { name: 'Miso', avatar: 'Miso1.png' };
        // Two Display names, two {{char}} names, and a {{char}} name shared by a Display name of two other cards.
        for (const library of [twins, miras, [...twins, songbird]]) {
            expect(params(bindPortraitUrls(portrait('Mira'), open, library))).toEqual({ name: 'Mira', char: 'Miso', avatar: 'Miso1.png' });
            expect(bindPortraitUrls(portrait('Mira'), undefined, library)).toBe(portrait('Mira'));
        }
    });
});
