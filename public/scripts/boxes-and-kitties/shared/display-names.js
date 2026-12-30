// Display names for speakers and cast, shared by the server parsers and the browser views.
// Names that already carry an uppercase letter (or use a caseless script) keep the author's spelling.
export function speakerDisplayName(raw) {
    const name = String(raw ?? '').replace(/\s+/g, ' ').trim();
    if (!name) return '';
    if (/\p{Lu}/u.test(name)) return name;
    return name.replace(/(^|[\s\-'’])(\p{L})/gu, (whole, lead, letter) => `${lead}${letter.toLocaleUpperCase()}`);
}

/** Picks the authored, capitalised spelling over a lowercase register collision. */
export function canonicalNpcName(...candidates) {
    const names = candidates.map(name => String(name ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean);
    return names.find(name => /\p{Lu}/u.test(name)) ?? speakerDisplayName(names[0] ?? '');
}
