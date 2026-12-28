const BOOK = Object.freeze({
    name: 'Mecha-Kris’ World',
    file: new URL('../../default/content/home-characters/mecha-kris/lorebook.json', import.meta.url),
});

const storyBooks = new Map([
    ['the-pale-blue-envelope', BOOK],
    ['noon-at-midnight', Object.freeze({ ...BOOK, omit: 'Pell' })],
]);

export function bundledStoryBook(storyId, originSeed = '') {
    const original = typeof originSeed === 'string' ? /^bundled\|([a-z0-9-]+)$/.exec(originSeed)?.[1] : null;
    return storyBooks.get(storyId) ?? storyBooks.get(original) ?? null;
}
