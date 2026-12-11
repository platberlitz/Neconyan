import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { assembleLocaleData } from '../public/scripts/locale-assembly.js';
import { formatInterfaceCount, formatLocalizedCount } from '../public/scripts/localization-format.js';

const quantities = [0, 1, 2, 3, 5, 11, 21, 22, 100];
const categories = {
    en:    'other one other other other other other other other',
    ru:    'many one few few many many one few many',
    is:    'other one other other other other one other other',
    ar:    'zero one two few few many many many other',
    ja:    'other other other other other other other other other',
};

function language(locale, dictionary = {}) {
    return {
        getCurrentLocale: () => locale,
        translate: (english, key) => Object.hasOwn(dictionary, key) ? dictionary[key] : english,
    };
}

test('a count selects the translated frame for the raw number in the chosen language', () => {
    const words = { zero: 'nothing', one: 'single', two: 'pair', few: 'several', many: 'multiple', other: 'remainder' };
    const translations = Object.fromEntries(Object.entries(words).map(([category, word]) =>
        [`scoped.count.queue_files_${category}`, `${word} (\${0})`]));
    for (const [locale, order] of Object.entries(categories)) {
        const expected = order.split(' ');
        for (const [index, count] of quantities.entries()) {
            assert.equal(formatInterfaceCount('queue_files', count, language(locale, translations)),
                `${words[expected[index]]} (${count.toLocaleString(locale)})`);
        }
    }
    assert.equal(formatInterfaceCount('queue_files', 10001, language('is', translations)), 'single (10.001)');
});

test('every sense keeps its own scoped agreement and the missing category uses correct English', () => {
    const senses = {
        creator_characters: ['character', 'characters'], commands: ['command', 'commands'], queue_files: ['file', 'files'],
        context_lorebooks: ['lorebook', 'lorebooks'], context_picked: ['picked', 'picked'], context_messages: ['msg', 'msgs'],
        context_tools: ['tool', 'tools'], context_overrides: ['override', 'overrides'], context_shared: ['shared', 'shared'],
        context_custom: ['custom', 'custom'], tags: ['tag', 'tags'], folders: ['folder', 'folders'],
        tags_selected: ['selected', 'selected'], characters_selected: ['selected', 'selected'], matches: ['match', 'matches'],
        swipes: ['swipe', 'swipes'], tokens: ['token', 'tokens'], tokens_avg: ['token avg', 'tokens avg'],
        tokens_estimated: ['token (estimated)', 'tokens (estimated)'], tokens_approx: ['token', 'tokens', 'approximately '],
        janny_retry: ['second', 'seconds', 'in '],
        catelier_purrks: ['Purrk', 'Purrks'], catelier_library_books: ['library lorebook', 'library lorebooks'],
        catelier_entry_changes: ['entry change to review', 'entry changes to review'],
        catelier_regex_matches: ['match', 'matches'].map(word => `${word}. Static preview: macros, trim strings and live chat settings are not evaluated.`),
        catelier_web_found: ['result found. Writing…', 'results found. Writing…', 'Searched the web: '],
        catelier_web_reused: ['web result gathered for this proposal.', 'web results gathered for this proposal.', 'Using the '],
        catelier_lore_pulled: ['entry from Default, History.', 'entries from Default, History.', 'Checked lorebooks: pulled '],
    };
    for (const [sense, [singular, plural, prefix = '']] of Object.entries(senses)) {
        const data = { [`scoped.count.${sense}_few`]: `[\${0}] ${sense}`, '${0} selected': 'wrong', '${0} files': 'wrong' };
        assert.equal(formatInterfaceCount(sense, 22, language('ru', data)), `[22] ${sense}`);
        // Only the lorebook count takes a second value, the names.
        assert.equal(formatInterfaceCount(sense, 21, language('ru', data), 'Default, History'), `${prefix}21 ${plural}`);
        assert.equal(formatInterfaceCount(sense, 1, language('ja', data), 'Default, History'), `${prefix}1 ${singular}`);
    }
    // A real translation may be identical to English. Presence, not string inequality, selects it.
    assert.equal(formatInterfaceCount('queue_files', 21, language('ru', { 'scoped.count.queue_files_one': '${0} file' })), '21 file');
});

test('missing or silently substituted plural rules preserve readable English and legacy formatting', t => {
    const scoped = { 'scoped.count.queue_files_one': 'wrong ${0}', 'scoped.count.queue_files_other': 'wrong ${0}' };
    assert.equal(formatInterfaceCount('queue_files', 21, language('zz-ZZ', scoped)), '21 files');
    t.mock.method(Intl, 'PluralRules', function () { throw new RangeError('No locale data'); });
    assert.equal(formatInterfaceCount('queue_files', 1, language('ja-JP', scoped)), '1 file');
    assert.equal(formatInterfaceCount('queue_files', 5, language('ja-JP', scoped)), '5 files');
    assert.equal(formatLocalizedCount(21, 'ru', { one: () => 'one ${0}', many: () => 'legacy ${0}' }), 'legacy 21');
});

test('existing Turkish noun and adjective frames retain their shipped readings', () => {
    const read = path => JSON.parse(readFileSync(new URL(`../public/locales/${path}.json`, import.meta.url), 'utf8'));
    const { dictionary } = assembleLocaleData({ base: read('tr-tr'), supplement: read('neconyan/tr-tr'), catalogue: read('neconyan/en') });
    const turkish = language('tr-tr', dictionary);
    for (const [sense, noun] of Object.entries({
        commands: 'komut', tags: 'etiket', folders: 'klasör', matches: 'eşleşme',
        tags_selected: 'seçili', characters_selected: 'seçili', swipes: 'yanıt', tokens: 'token',
    })) {
        for (const n of [1, 2, 21]) assert.equal(formatInterfaceCount(sense, n, turkish), `${n} ${noun}`);
    }
});
