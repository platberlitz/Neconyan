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

// Keep the literal registrations with their grammatical sense so the catalogue can extract each category.
const interfaceCounts = {
    creator_characters: {
        zero: translate => translate('${0} characters', 'scoped.count.creator_characters_zero'),
        one: translate => translate('${0} character', 'scoped.count.creator_characters_one'),
        two: translate => translate('${0} characters', 'scoped.count.creator_characters_two'),
        few: translate => translate('${0} characters', 'scoped.count.creator_characters_few'),
        many: translate => translate('${0} characters', 'scoped.count.creator_characters_many'),
        other: translate => translate('${0} characters', 'scoped.count.creator_characters_other'),
    },
    commands: {
        zero: translate => translate('${0} commands', 'scoped.count.commands_zero'),
        one: translate => translate('${0} command', 'scoped.count.commands_one'),
        two: translate => translate('${0} commands', 'scoped.count.commands_two'),
        few: translate => translate('${0} commands', 'scoped.count.commands_few'),
        many: translate => translate('${0} commands', 'scoped.count.commands_many'),
        other: translate => translate('${0} commands', 'scoped.count.commands_other'),
    },
    queue_files: {
        zero: translate => translate('${0} files', 'scoped.count.queue_files_zero'),
        one: translate => translate('${0} file', 'scoped.count.queue_files_one'),
        two: translate => translate('${0} files', 'scoped.count.queue_files_two'),
        few: translate => translate('${0} files', 'scoped.count.queue_files_few'),
        many: translate => translate('${0} files', 'scoped.count.queue_files_many'),
        other: translate => translate('${0} files', 'scoped.count.queue_files_other'),
    },
    context_lorebooks: {
        zero: translate => translate('${0} lorebooks', 'scoped.count.context_lorebooks_zero'),
        one: translate => translate('${0} lorebook', 'scoped.count.context_lorebooks_one'),
        two: translate => translate('${0} lorebooks', 'scoped.count.context_lorebooks_two'),
        few: translate => translate('${0} lorebooks', 'scoped.count.context_lorebooks_few'),
        many: translate => translate('${0} lorebooks', 'scoped.count.context_lorebooks_many'),
        other: translate => translate('${0} lorebooks', 'scoped.count.context_lorebooks_other'),
    },
    context_picked: {
        zero: translate => translate('${0} picked', 'scoped.count.context_picked_zero'),
        one: translate => translate('${0} picked', 'scoped.count.context_picked_one'),
        two: translate => translate('${0} picked', 'scoped.count.context_picked_two'),
        few: translate => translate('${0} picked', 'scoped.count.context_picked_few'),
        many: translate => translate('${0} picked', 'scoped.count.context_picked_many'),
        other: translate => translate('${0} picked', 'scoped.count.context_picked_other'),
    },
    context_messages: {
        zero: translate => translate('${0} msgs', 'scoped.count.context_messages_zero'),
        one: translate => translate('${0} msg', 'scoped.count.context_messages_one'),
        two: translate => translate('${0} msgs', 'scoped.count.context_messages_two'),
        few: translate => translate('${0} msgs', 'scoped.count.context_messages_few'),
        many: translate => translate('${0} msgs', 'scoped.count.context_messages_many'),
        other: translate => translate('${0} msgs', 'scoped.count.context_messages_other'),
    },
    context_tools: {
        zero: translate => translate('${0} tools', 'scoped.count.context_tools_zero'),
        one: translate => translate('${0} tool', 'scoped.count.context_tools_one'),
        two: translate => translate('${0} tools', 'scoped.count.context_tools_two'),
        few: translate => translate('${0} tools', 'scoped.count.context_tools_few'),
        many: translate => translate('${0} tools', 'scoped.count.context_tools_many'),
        other: translate => translate('${0} tools', 'scoped.count.context_tools_other'),
    },
    context_overrides: {
        zero: translate => translate('${0} overrides', 'scoped.count.context_overrides_zero'),
        one: translate => translate('${0} override', 'scoped.count.context_overrides_one'),
        two: translate => translate('${0} overrides', 'scoped.count.context_overrides_two'),
        few: translate => translate('${0} overrides', 'scoped.count.context_overrides_few'),
        many: translate => translate('${0} overrides', 'scoped.count.context_overrides_many'),
        other: translate => translate('${0} overrides', 'scoped.count.context_overrides_other'),
    },
    context_shared: {
        zero: translate => translate('${0} shared', 'scoped.count.context_shared_zero'),
        one: translate => translate('${0} shared', 'scoped.count.context_shared_one'),
        two: translate => translate('${0} shared', 'scoped.count.context_shared_two'),
        few: translate => translate('${0} shared', 'scoped.count.context_shared_few'),
        many: translate => translate('${0} shared', 'scoped.count.context_shared_many'),
        other: translate => translate('${0} shared', 'scoped.count.context_shared_other'),
    },
    context_custom: {
        zero: translate => translate('${0} custom', 'scoped.count.context_custom_zero'),
        one: translate => translate('${0} custom', 'scoped.count.context_custom_one'),
        two: translate => translate('${0} custom', 'scoped.count.context_custom_two'),
        few: translate => translate('${0} custom', 'scoped.count.context_custom_few'),
        many: translate => translate('${0} custom', 'scoped.count.context_custom_many'),
        other: translate => translate('${0} custom', 'scoped.count.context_custom_other'),
    },
    tags: {
        zero: translate => translate('${0} tags', 'scoped.count.tags_zero'),
        one: translate => translate('${0} tag', 'scoped.count.tags_one'),
        two: translate => translate('${0} tags', 'scoped.count.tags_two'),
        few: translate => translate('${0} tags', 'scoped.count.tags_few'),
        many: translate => translate('${0} tags', 'scoped.count.tags_many'),
        other: translate => translate('${0} tags', 'scoped.count.tags_other'),
    },
    folders: {
        zero: translate => translate('${0} folders', 'scoped.count.folders_zero'),
        one: translate => translate('${0} folder', 'scoped.count.folders_one'),
        two: translate => translate('${0} folders', 'scoped.count.folders_two'),
        few: translate => translate('${0} folders', 'scoped.count.folders_few'),
        many: translate => translate('${0} folders', 'scoped.count.folders_many'),
        other: translate => translate('${0} folders', 'scoped.count.folders_other'),
    },
    tags_selected: {
        zero: translate => translate('${0} selected', 'scoped.count.tags_selected_zero'),
        one: translate => translate('${0} selected', 'scoped.count.tags_selected_one'),
        two: translate => translate('${0} selected', 'scoped.count.tags_selected_two'),
        few: translate => translate('${0} selected', 'scoped.count.tags_selected_few'),
        many: translate => translate('${0} selected', 'scoped.count.tags_selected_many'),
        other: translate => translate('${0} selected', 'scoped.count.tags_selected_other'),
    },
    characters_selected: {
        zero: translate => translate('${0} selected', 'scoped.count.characters_selected_zero'),
        one: translate => translate('${0} selected', 'scoped.count.characters_selected_one'),
        two: translate => translate('${0} selected', 'scoped.count.characters_selected_two'),
        few: translate => translate('${0} selected', 'scoped.count.characters_selected_few'),
        many: translate => translate('${0} selected', 'scoped.count.characters_selected_many'),
        other: translate => translate('${0} selected', 'scoped.count.characters_selected_other'),
    },
    matches: {
        zero: translate => translate('${0} matches', 'scoped.count.matches_zero'),
        one: translate => translate('${0} match', 'scoped.count.matches_one'),
        two: translate => translate('${0} matches', 'scoped.count.matches_two'),
        few: translate => translate('${0} matches', 'scoped.count.matches_few'),
        many: translate => translate('${0} matches', 'scoped.count.matches_many'),
        other: translate => translate('${0} matches', 'scoped.count.matches_other'),
    },
    swipes: {
        zero: translate => translate('${0} swipes', 'scoped.count.swipes_zero'),
        one: translate => translate('${0} swipe', 'scoped.count.swipes_one'),
        two: translate => translate('${0} swipes', 'scoped.count.swipes_two'),
        few: translate => translate('${0} swipes', 'scoped.count.swipes_few'),
        many: translate => translate('${0} swipes', 'scoped.count.swipes_many'),
        other: translate => translate('${0} swipes', 'scoped.count.swipes_other'),
    },
    tokens: {
        zero: translate => translate('${0} tokens', 'scoped.count.tokens_zero'),
        one: translate => translate('${0} token', 'scoped.count.tokens_one'),
        two: translate => translate('${0} tokens', 'scoped.count.tokens_two'),
        few: translate => translate('${0} tokens', 'scoped.count.tokens_few'),
        many: translate => translate('${0} tokens', 'scoped.count.tokens_many'),
        other: translate => translate('${0} tokens', 'scoped.count.tokens_other'),
    },
    tokens_avg: {
        zero: translate => translate('${0} tokens avg', 'scoped.count.tokens_avg_zero'),
        one: translate => translate('${0} token avg', 'scoped.count.tokens_avg_one'),
        two: translate => translate('${0} tokens avg', 'scoped.count.tokens_avg_two'),
        few: translate => translate('${0} tokens avg', 'scoped.count.tokens_avg_few'),
        many: translate => translate('${0} tokens avg', 'scoped.count.tokens_avg_many'),
        other: translate => translate('${0} tokens avg', 'scoped.count.tokens_avg_other'),
    },
    tokens_estimated: {
        zero: translate => translate('${0} tokens (estimated)', 'scoped.count.tokens_estimated_zero'),
        one: translate => translate('${0} token (estimated)', 'scoped.count.tokens_estimated_one'),
        two: translate => translate('${0} tokens (estimated)', 'scoped.count.tokens_estimated_two'),
        few: translate => translate('${0} tokens (estimated)', 'scoped.count.tokens_estimated_few'),
        many: translate => translate('${0} tokens (estimated)', 'scoped.count.tokens_estimated_many'),
        other: translate => translate('${0} tokens (estimated)', 'scoped.count.tokens_estimated_other'),
    },
    tokens_approx: {
        zero: translate => translate('approximately ${0} tokens', 'scoped.count.tokens_approx_zero'),
        one: translate => translate('approximately ${0} token', 'scoped.count.tokens_approx_one'),
        two: translate => translate('approximately ${0} tokens', 'scoped.count.tokens_approx_two'),
        few: translate => translate('approximately ${0} tokens', 'scoped.count.tokens_approx_few'),
        many: translate => translate('approximately ${0} tokens', 'scoped.count.tokens_approx_many'),
        other: translate => translate('approximately ${0} tokens', 'scoped.count.tokens_approx_other'),
    },
};

// These Turkish count frames predate scoped keys. Each supplied noun or adjective
// already follows every numeral unchanged. No other locale inherits these short keys.
const turkishCountFrames = {
    commands: '${0} commands', tags: '${0} tags', folders: '${0} folders', matches: '${0} matches',
    tags_selected: '${0} selected', characters_selected: '${0} selected', swipes: '${0} swipes', tokens: '${0} tokens',
};

let pluralLocale;
let pluralRules;
function countCategory(count, locale) {
    if (locale !== pluralLocale) {
        pluralLocale = locale;
        pluralRules = undefined;
        try {
            const candidate = new Intl.PluralRules(locale);
            if (languageOf(candidate.resolvedOptions().locale) === languageOf(locale)) pluralRules = candidate;
        } catch {
            // Without rules for this locale a translated category cannot be chosen reliably.
        }
    }
    return pluralRules?.select(count);
}

/** Pluralise using the raw count. A missing scoped category falls back to the English category for this number. */
export function formatInterfaceCount(sense, count, i18n) {
    const locale = i18n?.getCurrentLocale?.() || 'en';
    const lookup = i18n?.translate;
    const forms = interfaceCounts[sense];
    const category = countCategory(count, locale);
    let frame = category && lookup && forms[category]((_english, key) => lookup('', key));
    if (!frame && languageOf(locale) === 'tr' && turkishCountFrames[sense] && lookup) {
        frame = lookup('', turkishCountFrames[sense]);
    }
    if (!frame) frame = forms[count === 1 ? 'one' : 'other'](english => english);
    let number = String(count);
    try { number = count.toLocaleString(locale); } catch { /* Keep raw digits if the locale is unsupported. */ }
    return formatLocaleSlots(frame, number);
}
