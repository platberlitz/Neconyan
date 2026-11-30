import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { assembleLocaleData } from '../public/scripts/locale-assembly.js';
import { agentUpdateSuccessFallbackKey, formatInterfaceCount, formatInterfaceSlots, formatLocaleNumber, formatLocalizedCount } from '../public/scripts/localization-format.js';
import { gameStatusCaption } from '../public/scripts/neconyan-conversation/games/captions.js';
import { buildConversationGamesContext } from '../public/scripts/neconyan-conversation/games/prompt-context.js';
import { RULES as mines } from '../public/scripts/neconyan-conversation/games/rules/minesweeper.js';

const hooks = (locale, entries = {}) => ({
    getCurrentLocale: () => locale,
    translate: (fallback, key) => entries[key] ?? fallback,
});

test('whole captions select the category from the raw count and preserve reordered, literal slots', () => {
    const expected = {
        'en': [[1, 'one'], [2, 'other']],
        'ru': [[1, 'one'], [2, 'few'], [5, 'many'], [11, 'many'], [21, 'one'], [22, 'few']],
        'ar': [[0, 'zero'], [1, 'one'], [2, 'two'], [3, 'few'], [11, 'many'], [100, 'other']],
        'is': [[1, 'one'], [11, 'other'], [21, 'one']],
        'ja': [[1, 'other']],
    };
    const forms = Object.fromEntries(['zero', 'one', 'two', 'few', 'many', 'other'].map(category => [
        'scoped.count.tags_confirm_delete_' + category, category + ' ${1} / ${0}',
    ]));
    const name = '<b>$& ${0} Update all</b>';
    for (const [locale, samples] of Object.entries(expected)) {
        for (const [count, category] of samples) {
            assert.equal(formatInterfaceCount('tags_confirm_delete', count, hooks(locale, forms), name),
                category + ' ' + name + ' / ' + count.toLocaleString(locale));
        }
    }
    assert.equal(formatInterfaceCount('scratchpad_share_depth', 2345, hooks('de-DE', {
        'scoped.count.scratchpad_share_depth_other': '${1} → ${0} / ${10}',
    }), '7', ...Array(8).fill('unused'), name), '7 → 2.345 / ' + name);
    assert.equal(formatInterfaceSlots('${2} / ${1} / ${0}', hooks('de-DE'), 12345, '00012345', name), name + ' / 00012345 / 12.345');
});

test('missing categories and unavailable or unsupported Intl select English from the exact count', t => {
    const partial = { 'scoped.count.games_mines_won_few': 'few: ${0}' };
    assert.equal(formatInterfaceCount('games_mines_won', 2, hooks('ru', partial)), 'few: 2');
    assert.equal(formatInterfaceCount('games_mines_won', 21, hooks('ru', partial)), 'Field cleared. Every safe cell uncovered in 21 moves.');
    assert.equal(formatInterfaceCount('games_mines_won', 1, hooks('ja', partial)), 'Field cleared. Every safe cell uncovered in 1 move.');
    assert.equal(formatInterfaceCount('tokens', 1, hooks('zz-ZZ', { 'scoped.count.tokens_one': 'wrong' })), '1 token');
    assert.equal(formatLocaleNumber(12345, 'zz-ZZ'), '12345');
    t.mock.method(Intl, 'PluralRules', function () { throw new RangeError('Unavailable'); });
    t.mock.method(Intl, 'NumberFormat', function () { throw new RangeError('Unavailable'); });
    assert.equal(formatInterfaceCount('tokens', 12345, hooks('hu', { 'scoped.count.tokens_other': 'wrong' })), '12345 tokens');
    assert.equal(formatLocalizedCount(1, 'hu', { one: () => '${0} item', many: () => 'count: ${0}', oneCategory: true }), '1 item');
});

const readLocale = file => JSON.parse(readFileSync(new URL('../public/locales/' + file + '.json', import.meta.url)));
test('shipped Turkish count frames remain available until their scoped replacements arrive', () => {
    const { dictionary } = assembleLocaleData({ base: readLocale('tr-tr'), supplement: readLocale('neconyan/tr-tr'), catalogue: readLocale('neconyan/en-aliases') });
    const tr = hooks('tr-tr', dictionary);
    assert.equal(formatInterfaceCount('purrk_resting', 1, tr), '1 tur dinlenmede');
    assert.equal(formatInterfaceCount('miso_apply_settings', 1, tr), '1 ayarı uygulayın');
    assert.equal(formatInterfaceCount('miso_apply_settings', 2000, tr), '2.000 ayarı uygulayın');
    assert.equal(formatInterfaceCount('miso_applying_settings', 2, tr), '2 ayar uygulanıyor…');
    assert.equal(formatInterfaceCount('miso_restoring_settings', 1, tr), '1 ayar geri konuyor…');
    assert.equal(formatInterfaceCount('miso_restoring_settings', 2, tr), '2 ayar geri konuyor…');
    assert.equal(formatInterfaceCount('scratchpad_notes', 2, tr), '2 not');
    assert.equal(formatInterfaceCount('scratchpad_summary_coverage', 1, tr),
        'Covers 1 earlier message. Checked against the conversation before each use; rebuilt if that message changes.');
    assert.equal(formatInterfaceCount('folder_character_count', 2, tr), '2 characters');
    assert.equal(formatInterfaceCount('ica_update_all_title', 2, tr), 'Daha yeni sürümü olan 2 ajanı güncelle');
    assert.equal(formatInterfaceCount('ica_update_all_title', 2, hooks('tr-tr', { ...dictionary,
        'scoped.count.ica_update_all_title_other': 'Scoped: ${0}',
    })), 'Scoped: 2');
    assert.equal(formatInterfaceCount('tokens', 2, tr), dictionary['${0} tokens'].replace('${0}', '2'));
});

test('bulk update uses only compatible shipped success frames for one and retains them for multiple agents', () => {
    const oldKey = 'Updated ${0} agent(s) to their latest templates.';
    const english = 'Agents updated to their latest templates: ${0}.';
    const safeAtOne = new Set(['ja-jp', 'ko-kr', 'th-th', 'zh-cn', 'zh-tw']);
    const catalogue = readLocale('neconyan/en-aliases');
    const locales = readLocale('lang').map(entry => entry.lang).filter(locale => locale !== 'en');
    assert.equal(locales.length, 17);
    for (const locale of locales) {
        const { dictionary } = assembleLocaleData({ base: readLocale(locale), supplement: readLocale('neconyan/' + locale), catalogue });
        assert.ok(dictionary[oldKey], locale);
        for (const count of [1, 2, 21]) {
            const key = agentUpdateSuccessFallbackKey(count, locale);
            const useLegacy = count !== 1 || safeAtOne.has(locale);
            assert.equal(key, useLegacy ? oldKey : undefined, `${locale}: ${count}`);
            const frame = typeof key === 'string' && Object.hasOwn(dictionary, key) ? dictionary[key] : english;
            const expected = useLegacy ? dictionary[oldKey] : english;
            assert.equal(formatInterfaceSlots(frame, hooks(locale), count),
                expected.replace('${0}', count.toLocaleString(locale)), `${locale}: ${count}`);
        }
    }
    assert.equal(agentUpdateSuccessFallbackKey(21, 'en'), undefined);
});

test('a one-move win has separate interface text and canonical board and conversation descriptions', () => {
    const random = () => 0.9999999;
    const fresh = mines.createState({ options: { size: 'easy' }, random });
    const state = mines.applyMove(fresh, { row: 3, col: 3, value: 'reveal' }, { random });
    const status = mines.status(state);
    assert.equal(status.winner, 'you');
    assert.equal(state.moves, 1);
    assert.equal(status.detail, 'Every safe cell uncovered in 1 moves.');
    assert.match(mines.promptBoard(state), /The field is cleared\.$/);
    const record = { id: mines.id, state };
    const prompt = buildConversationGamesContext(record);
    assert.ok(prompt.includes(status.detail));
    assert.equal(gameStatusCaption(mines, state, status, english => english), 'Field cleared. Every safe cell uncovered in 1 move.');
    assert.equal(gameStatusCaption(mines, state, status, hooks('ja', {
        'scoped.count.games_mines_won_other': '[${0}] solved',
    }).translate, 'ja'), '[1] solved');
    assert.equal(buildConversationGamesContext(record), prompt);
});
