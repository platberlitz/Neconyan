// Display names for speakers and cast, shared by the server parsers and the browser views.
// Names that already carry an uppercase letter (or use a caseless script) keep the author's spelling.
export function speakerDisplayName(raw) {
    const name = String(raw ?? '').replace(/\s+/g, ' ').trim();
    if (!name) return '';
    if (/\p{Lu}/u.test(name)) return name;
    return name.replace(/(^|[\s\-'’])(\p{L})/gu, (whole, lead, letter) => `${lead}${letter.toLocaleUpperCase()}`);
}

// Only strip explicit role tags. A hyphen inside a name is part of the name.
const ROLE_PREFIX = /^(?:(?:npc|non[- ]player character|character|cast|supporting[- ]cast)\s*[-_\u2013\u2014]\s*)+(?=[\p{L}\p{N}])/iu;
const GM_AVATAR = /^(?:npc-)?gm-avatar$/i;

export function stripNpcNamePrefix(raw) {
    const name = String(raw ?? '').replace(/\s+/g, ' ').trim();
    return GM_AVATAR.test(name) ? name : name.replace(ROLE_PREFIX, '');
}

/** For names supplied by the story model, including names in saved Register entries. */
export function generatedNpcName(raw) {
    return speakerDisplayName(stripNpcNamePrefix(raw));
}

/** Picks the authored, capitalised spelling over a lowercase register collision. */
export function canonicalNpcName(...candidates) {
    const names = candidates.map(name => String(name ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean);
    return names.find(name => /\p{Lu}/u.test(name)) ?? speakerDisplayName(names[0] ?? '');
}
