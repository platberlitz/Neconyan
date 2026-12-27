import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_BOOKMARKS, normalizeBookmarks, toBookmark } from '../public/scripts/extensions/third-party/Neconyan-BotSearcher/client/bookmarks.js';

const card = {
    source: 'chub', id: 'mira/lantern', name: 'Mira', tagline: 'Keeps the lighthouse.', creator: 'harbour',
    contentRating: 'sensitive', thumbUrl: 'https://chub.ai/a.webp', thumbRef: 'signed', pageUrl: 'https://chub.ai/mira',
    importUrl: 'https://chub.ai/mira.png', nativeImport: true,
};

test('a bookmark keeps what the list and the importer need, and nothing tied to a login', () => {
    const saved = toBookmark({ ...card, accountRef: 'session-only', tags: ['sea'], description: 'Long text' }, 5);
    assert.deepEqual(saved, { ...card, savedAt: 5 });
});

test('ratings a source did not report stay unknown', () => {
    assert.equal(toBookmark({ ...card, contentRating: undefined }).contentRating, 'unknown');
    assert.equal(toBookmark({ ...card, contentRating: 'sfw' }).contentRating, 'sfw');
});

test('cards that cannot be opened again are refused, and unsafe links are dropped', () => {
    assert.equal(toBookmark({ ...card, id: '' }), null);
    assert.equal(toBookmark({ ...card, source: '../chub' }), null);
    assert.equal(toBookmark(null), null);
    const saved = toBookmark({ ...card, pageUrl: 'javascript:alert(1)', thumbUrl: 'http://chub.ai/a.webp' });
    assert.equal(saved.pageUrl, null);
    assert.equal(saved.thumbUrl, null);
});

test('a stored list survives damage, repeats and an oversized file', () => {
    assert.deepEqual(normalizeBookmarks('nonsense'), []);
    const list = normalizeBookmarks([{ ...card, savedAt: 9 }, null, 7, { ...card, savedAt: 1 }, { ...card, source: 'wyvern', savedAt: 3 }]);
    assert.deepEqual(list.map(entry => [entry.source, entry.savedAt]), [['chub', 9], ['wyvern', 3]]);
    assert.deepEqual(normalizeBookmarks(list), list);
    assert.equal(normalizeBookmarks(Array.from({ length: MAX_BOOKMARKS + 20 }, (_, index) => ({ ...card, id: `card-${index}` }))).length, MAX_BOOKMARKS);
});
