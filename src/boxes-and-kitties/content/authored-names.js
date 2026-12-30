// These are existing people of two specific bundled worlds, not names a
// generated story may pick. A first name by itself is still checked.
const NAMES = new Map([
    ['the-pale-blue-envelope', 'Gideon Marlowe'],
    ['noon-at-midnight', 'Viktor Novak'],
]);

export function withoutAuthoredNames(text, storyId, { entity = false } = {}) {
    const name = NAMES.get(storyId);
    if (!name) return text;
    if (entity) return text === name ? '' : text;
    return text.replace(new RegExp(`\\b${name}\\b`, 'g'), match => ' '.repeat(match.length));
}
