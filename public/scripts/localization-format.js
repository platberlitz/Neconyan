/** Formats numbered caption slots without interpreting replacement text. */
export function formatLocaleSlots(pattern, ...values) {
    return pattern.replace(/\$\{(\d+)\}/g, (slot, index) => values[index] ?? slot);
}

/**
 * Formats an existing pair of scoped count captions. Opt into a locale's plural
 * categories only for frames written for those categories. Other legacy frames
 * use an exact-one caption and a count-neutral caption for all other numbers.
 */
export function formatLocalizedCount(count, locale, {
    one, many, other = many, oneCategory = false, manyCategory, number = String(count),
}) {
    let category = count === 1 ? 'one' : 'other';
    if (oneCategory || manyCategory) {
        try {
            const rules = new Intl.PluralRules(locale);
            if (languageOf(rules.resolvedOptions().locale) === languageOf(locale)) category = rules.select(count);
        } catch {
            // Keep exact-one and the neutral frame available with limited Intl.
        }
    }
    const isOne = oneCategory ? category === 'one' : count === 1;
    const frame = isOne ? one : !manyCategory || category === manyCategory ? many : other;
    return formatLocaleSlots(frame(), number);
}

function languageOf(locale) {
    return locale.toLowerCase().split('-')[0];
}

/** Formats a reasoning-level list, including browsers with incomplete list locale data. */
export function formatLocalizedList(items, locale, type, getJoiner) {
    if (items.length < 2) return items[0] ?? '';
    const language = languageOf(locale);
    try {
        const list = new Intl.ListFormat(locale, { type });
        if (languageOf(list.resolvedOptions().locale) === language) {
            if (language !== 'is') return list.format(items);
            const parts = list.formatToParts(items);
            // Older ICU versions can report Icelandic while emitting an English joiner.
            const hasEnglishJoiner = parts.some(part =>
                part.type === 'literal' && /\b(?:and|or)\b/i.test(part.value));
            if (!hasEnglishJoiner) return parts.map(part => part.value).join('');
        }
    } catch {
        // Intl.ListFormat may be unavailable or reject the requested locale.
    }
    const joiner = getJoiner();
    return joiner ? `${items.slice(0, -1).join(', ')} ${joiner} ${items.at(-1)}` : items.join(', ');
}
