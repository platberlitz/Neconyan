import { describe, expect, jest, test } from '@jest/globals';
import { MiniEvent, installMiniDom } from './boxes-and-kitties-mini-dom.js';

jest.unstable_mockModule('../public/scripts/i18n.js', () => ({
    localizeMessage: text => text,
    t: (strings, ...values) => String.raw({ raw: strings }, ...values),
}));
jest.unstable_mockModule('../public/scripts/ui-motion.js', () => ({
    revealUi: () => {},
    setUiVisibility: () => {},
}));

const { createLorebookFuzzyMatcher, filterAndRankLorebooks } = await import('../public/scripts/util/lorebook-fuzzy-search.js');
const { filterSelectPickerItems } = await import('../public/scripts/select-picker.js');
const { createLorebookPicker } = await import('../public/scripts/boxes-and-kitties/components/lore-picker.js');

describe('lorebook fuzzy search matching and ranking', () => {
    test('ranks exact, prefix, word, word-prefix and typo matches in order', () => {
        const books = [
            'Old Drgon Guild',
            'Ancient Dragonfire Codex',
            'Ancient Dragon Archive',
            'Dragon Lore',
            'Dragon',
        ];
        expect(filterAndRankLorebooks(books, 'dragon')).toEqual([
            'Dragon',
            'Dragon Lore',
            'Ancient Dragon Archive',
            'Ancient Dragonfire Codex',
            'Old Drgon Guild',
        ]);
    });

    test('matches typos and adjacent transpositions', () => {
        expect(filterAndRankLorebooks(['Fantasy World', 'Sci-Fi Almanac'], 'fantsy')).toEqual(['Fantasy World']);
        expect(filterAndRankLorebooks(['Tavern Keep', 'Starlight Almanac'], 'tvern')).toEqual(['Tavern Keep']);
        expect(filterAndRankLorebooks(['Lorebook Guide', 'Cooking Notes'], 'lrebook')).toEqual(['Lorebook Guide']);
        expect(filterAndRankLorebooks(['Dragon Lore', 'Tavern Keep'], 'drgaon')).toEqual(['Dragon Lore']);
    });

    test('matches out-of-order multi-word queries', () => {
        expect(filterAndRankLorebooks(['Tavern Keep', 'Dragon Lore'], 'keep tavern')).toEqual(['Tavern Keep']);
        expect(filterAndRankLorebooks(['Dragon Lore', 'Magic Kingdom'], 'lore dragon')).toEqual(['Dragon Lore']);
        expect(filterAndRankLorebooks(['Tavern Keep', 'Dragon Lore'], 'keep tvern')).toEqual(['Tavern Keep']);
    });

    test('matches compact ordered character subsequences and acronyms without matching noisy strings', () => {
        expect(filterAndRankLorebooks(['Dragon Lore', 'Tavern Keep', 'Starlight Almanac'], 'drgn')).toEqual(['Dragon Lore']);
        expect(filterAndRankLorebooks(['Magic Kingdom', 'Tavern Keep', 'Starlight Almanac'], 'mgk')).toEqual(['Magic Kingdom']);
        expect(filterAndRankLorebooks(['Dragon Lore World', 'Starlight Almanac'], 'dlw')).toEqual(['Dragon Lore World']);
        expect(filterAndRankLorebooks(['Fantasy Chronicles', 'Starlight Almanac'], 'fntsy')).toEqual(['Fantasy Chronicles']);

        // Reject unrelated noise.
        expect(filterAndRankLorebooks(['Ape', 'Dragon Lore'], 'api')).toEqual([]);
        expect(filterAndRankLorebooks(['Dragon Lore', 'Tavern Keep'], 'xyz')).toEqual([]);
        expect(filterAndRankLorebooks(['Dragon Lore Guild'], 'dog')).toEqual([]);
        expect(filterAndRankLorebooks(['Magic Kingdom'], 'mk')).toEqual([]);
    });

    test('folds case, Latin diacritics, Turkish dotted/dotless I and preserves non-Latin text', () => {
        expect(filterAndRankLorebooks(['Café Beau', 'Tavern Keep'], 'cafe')).toEqual(['Café Beau']);
        expect(filterAndRankLorebooks(['İstanbul Nights', 'Kuro Notes'], 'istanbul')).toEqual(['İstanbul Nights']);
        expect(filterAndRankLorebooks(['ドラゴンの伝承', 'Tavern Keep'], '伝承')).toEqual(['ドラゴンの伝承']);
    });

    test('matches folder names at lower weight than lorebook names and supports combined book + folder queries', () => {
        const items = [
            { name: 'Dragon Lore', folder: 'Fantasy Realms' },
            { name: 'Fantasy Almanac', folder: 'Reference' },
            { name: 'Magic Kingdom', folder: 'Fantasy Realms' },
            { name: 'Tavern Keep', folder: 'Towns' },
        ];

        const byFolder = filterAndRankLorebooks(items, 'fantsy', {
            getPrimary: item => item.name,
            getSecondary: item => item.folder,
        }).map(item => item.name);

        // Name match ranks ahead of folder-only matches, and folder ties keep original order.
        expect(byFolder).toEqual(['Fantasy Almanac', 'Dragon Lore', 'Magic Kingdom']);

        // Multi-word query combining book and folder name.
        const combined = filterAndRankLorebooks(items, 'fantasy dragon', {
            getPrimary: item => item.name,
            getSecondary: item => item.folder,
        }).map(item => item.name);
        expect(combined).toEqual(['Dragon Lore']);
    });

    test('ranks full-title typo and subsequence matches above partial multi-word titles', () => {
        expect(filterAndRankLorebooks(['Dragon Lore', 'Dragon'], 'drgaon')).toEqual(['Dragon', 'Dragon Lore']);
        expect(filterAndRankLorebooks(['Dragon Lore', 'Dragon'], 'drgn')).toEqual(['Dragon', 'Dragon Lore']);
    });

    test('preserves original order when query is empty or scores tie', () => {
        const books = ['Zephyr Lore', 'Amber Lore', 'Makiri Notes'];
        expect(filterAndRankLorebooks(books, '')).toEqual(books);
        expect(filterAndRankLorebooks(books, '   ')).toEqual(books);
        expect(filterAndRankLorebooks(['Zephyr Lore', 'Amber Lore'], 'lore')).toEqual(['Zephyr Lore', 'Amber Lore']);
    });

    test('matcher returns 0 for non-matches and positive score for matches', () => {
        const matcher = createLorebookFuzzyMatcher('tvern');
        expect(matcher('Tavern Keep')).toBeGreaterThan(0);
        expect(matcher('Dragon Lore')).toBe(0);
    });
});

describe('select-picker fuzzy filtering', () => {
    const options = [
        { label: 'Starlight Almanac', value: '0' },
        { label: 'Magic Kingdom', value: '1' },
        { label: 'Dragon Lore', value: '2' },
        { label: 'Tavern Keep', value: '3' },
        { label: 'Dragon', value: '4' },
    ];

    test('matches typos, out-of-order words and subsequences and ranks by relevance when fuzzy is enabled', () => {
        expect(filterSelectPickerItems(options, 'tvern', { fuzzy: true }).map(m => m.option.label))
            .toEqual(['Tavern Keep']);
        expect(filterSelectPickerItems(options, 'keep tavern', { fuzzy: true }).map(m => m.option.label))
            .toEqual(['Tavern Keep']);
        expect(filterSelectPickerItems(options, 'mgk', { fuzzy: true }).map(m => m.option.label))
            .toEqual(['Magic Kingdom']);
        expect(filterSelectPickerItems(options, 'dragon', { fuzzy: true }).map(m => m.option.label))
            .toEqual(['Dragon', 'Dragon Lore']);
    });

    test('keeps strict substring behaviour when fuzzy is disabled', () => {
        expect(filterSelectPickerItems(options, 'tvern', { fuzzy: false })).toEqual([]);
        expect(filterSelectPickerItems(options, 'mgk', { fuzzy: false })).toEqual([]);
        expect(filterSelectPickerItems(options, 'tavern', { fuzzy: false }).map(m => m.option.label))
            .toEqual(['Tavern Keep']);
    });

    test('preserves alphabetical sortByLabel order when query is empty or scores tie', () => {
        expect(filterSelectPickerItems(options, '', { fuzzy: true, sortByLabel: true }).map(m => m.option.label))
            .toEqual(['Dragon', 'Dragon Lore', 'Magic Kingdom', 'Starlight Almanac', 'Tavern Keep']);
    });
});

describe('Boxes & Kitties lorebook picker fuzzy search', () => {
    const books = [
        { name: 'Starlight Almanac', entryCount: 12 },
        { name: 'Magic Kingdom', entryCount: 8 },
        { name: 'Dragon Lore', entryCount: 15 },
        { name: 'Tavern Keep', entryCount: 1 },
        { name: 'Dragon', entryCount: 4 },
    ];

    function mountPicker(opts = {}) {
        const dom = installMiniDom();
        const changes = [];
        const picker = createLorebookPicker({
            books,
            max: opts.max ?? 2,
            idPrefix: 'bk-test-lore',
            selected: opts.selected ?? [],
            onChange: next => changes.push(next),
        });
        dom.document.body.appendChild(picker.element);
        return { dom, picker, changes };
    }

    function visibleBookNames(root) {
        return root.querySelectorAll('.bk-lore-list input[type="checkbox"]').map(el => el.dataset.bkLoreBook);
    }

    test('filters and ranks lorebooks by typo, word order and subsequence, with live status and empty state', () => {
        const { picker } = mountPicker();
        const root = picker.element;
        const search = root.querySelector('[data-bk-lore-search]');
        const clearBtn = root.querySelector('[data-bk-lore-search-clear]');
        const match = root.querySelector('.bk-cast-picker-match');
        const empty = root.querySelector('.bk-cast-picker-empty');

        expect(clearBtn.hidden).toBe(true);
        expect(match.hidden).toBe(true);
        expect(visibleBookNames(root)).toEqual(['Starlight Almanac', 'Magic Kingdom', 'Dragon Lore', 'Tavern Keep', 'Dragon']);

        search.value = 'tvern';
        search.dispatchEvent(new MiniEvent('input'));
        expect(visibleBookNames(root)).toEqual(['Tavern Keep']);
        expect(clearBtn.hidden).toBe(false);
        expect(match.hidden).toBe(false);
        expect(match.textContent).toBe('1 of 5');
        expect(empty.hidden).toBe(true);

        search.value = 'drgn';
        search.dispatchEvent(new MiniEvent('input'));
        expect(visibleBookNames(root)).toEqual(['Dragon', 'Dragon Lore']);
        expect(match.textContent).toBe('2 of 5');

        search.value = 'zzzznotfound';
        search.dispatchEvent(new MiniEvent('input'));
        expect(visibleBookNames(root)).toEqual([]);
        expect(match.textContent).toBe('No matches');
        expect(empty.hidden).toBe(false);

        clearBtn.click();
        expect(search.value).toBe('');
        expect(clearBtn.hidden).toBe(true);
        expect(match.hidden).toBe(true);
        expect(empty.hidden).toBe(true);
        expect(visibleBookNames(root)).toEqual(['Starlight Almanac', 'Magic Kingdom', 'Dragon Lore', 'Tavern Keep', 'Dragon']);
    });

    test('preserves hidden checked selections across filtering and enforces the attachment limit', () => {
        const { picker, changes } = mountPicker({ max: 2, selected: ['Dragon Lore'] });
        const root = picker.element;
        const search = root.querySelector('[data-bk-lore-search]');

        // Filter to Tavern Keep so Dragon Lore is hidden, then check Tavern Keep.
        search.value = 'keep tavern';
        search.dispatchEvent(new MiniEvent('input'));
        expect(visibleBookNames(root)).toEqual(['Tavern Keep']);
        const tavernBox = root.querySelector('[data-bk-lore-book="Tavern Keep"]');
        tavernBox.checked = true;
        tavernBox.dispatchEvent(new MiniEvent('change'));

        expect(changes.at(-1)).toEqual(['Dragon Lore', 'Tavern Keep']);

        // Clear via Escape and verify both remain checked while unselected books are disabled at cap.
        const esc = new MiniEvent('keydown');
        esc.key = 'Escape';
        search.dispatchEvent(esc);
        expect(search.value).toBe('');
        expect(root.querySelector('[data-bk-lore-book="Dragon Lore"]').checked).toBe(true);
        expect(root.querySelector('[data-bk-lore-book="Tavern Keep"]').checked).toBe(true);
        expect(root.querySelector('[data-bk-lore-book="Magic Kingdom"]').disabled).toBe(true);
    });
});
