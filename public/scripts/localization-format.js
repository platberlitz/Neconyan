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
    games_mines_won: {
        zero: translate => translate('Field cleared. Every safe cell uncovered in ${0} moves.', 'scoped.count.games_mines_won_zero'),
        one: translate => translate('Field cleared. Every safe cell uncovered in ${0} move.', 'scoped.count.games_mines_won_one'),
        two: translate => translate('Field cleared. Every safe cell uncovered in ${0} moves.', 'scoped.count.games_mines_won_two'),
        few: translate => translate('Field cleared. Every safe cell uncovered in ${0} moves.', 'scoped.count.games_mines_won_few'),
        many: translate => translate('Field cleared. Every safe cell uncovered in ${0} moves.', 'scoped.count.games_mines_won_many'),
        other: translate => translate('Field cleared. Every safe cell uncovered in ${0} moves.', 'scoped.count.games_mines_won_other'),
    },
    games_picross_solved: {
        zero: translate => translate('Puzzle solved. Every clue reads correctly after ${0} taps.', 'scoped.count.games_picross_solved_zero'),
        one: translate => translate('Puzzle solved. Every clue reads correctly after ${0} tap.', 'scoped.count.games_picross_solved_one'),
        two: translate => translate('Puzzle solved. Every clue reads correctly after ${0} taps.', 'scoped.count.games_picross_solved_two'),
        few: translate => translate('Puzzle solved. Every clue reads correctly after ${0} taps.', 'scoped.count.games_picross_solved_few'),
        many: translate => translate('Puzzle solved. Every clue reads correctly after ${0} taps.', 'scoped.count.games_picross_solved_many'),
        other: translate => translate('Puzzle solved. Every clue reads correctly after ${0} taps.', 'scoped.count.games_picross_solved_other'),
    },
    purrk_resting: {
        zero: translate => translate('Resting for ${0} turns', 'scoped.count.purrk_resting_zero'),
        one: translate => translate('Resting for ${0} turn', 'scoped.count.purrk_resting_one'),
        two: translate => translate('Resting for ${0} turns', 'scoped.count.purrk_resting_two'),
        few: translate => translate('Resting for ${0} turns', 'scoped.count.purrk_resting_few'),
        many: translate => translate('Resting for ${0} turns', 'scoped.count.purrk_resting_many'),
        other: translate => translate('Resting for ${0} turns', 'scoped.count.purrk_resting_other'),
    },
    scene_director_timeout: {
        zero: translate => translate('The Scene Director took longer than ${0} seconds, so the usual order picked who speaks. A faster connection profile for the director, in the group\'s settings, helps.', 'scoped.count.scene_director_timeout_zero'),
        one: translate => translate('The Scene Director took longer than ${0} second, so the usual order picked who speaks. A faster connection profile for the director, in the group\'s settings, helps.', 'scoped.count.scene_director_timeout_one'),
        two: translate => translate('The Scene Director took longer than ${0} seconds, so the usual order picked who speaks. A faster connection profile for the director, in the group\'s settings, helps.', 'scoped.count.scene_director_timeout_two'),
        few: translate => translate('The Scene Director took longer than ${0} seconds, so the usual order picked who speaks. A faster connection profile for the director, in the group\'s settings, helps.', 'scoped.count.scene_director_timeout_few'),
        many: translate => translate('The Scene Director took longer than ${0} seconds, so the usual order picked who speaks. A faster connection profile for the director, in the group\'s settings, helps.', 'scoped.count.scene_director_timeout_many'),
        other: translate => translate('The Scene Director took longer than ${0} seconds, so the usual order picked who speaks. A faster connection profile for the director, in the group\'s settings, helps.', 'scoped.count.scene_director_timeout_other'),
    },
    scene_director_last_timeout: {
        zero: translate => translate('Last turn: the Scene Director took longer than ${0} seconds, so the usual order picked the speaker.', 'scoped.count.scene_director_last_timeout_zero'),
        one: translate => translate('Last turn: the Scene Director took longer than ${0} second, so the usual order picked the speaker.', 'scoped.count.scene_director_last_timeout_one'),
        two: translate => translate('Last turn: the Scene Director took longer than ${0} seconds, so the usual order picked the speaker.', 'scoped.count.scene_director_last_timeout_two'),
        few: translate => translate('Last turn: the Scene Director took longer than ${0} seconds, so the usual order picked the speaker.', 'scoped.count.scene_director_last_timeout_few'),
        many: translate => translate('Last turn: the Scene Director took longer than ${0} seconds, so the usual order picked the speaker.', 'scoped.count.scene_director_last_timeout_many'),
        other: translate => translate('Last turn: the Scene Director took longer than ${0} seconds, so the usual order picked the speaker.', 'scoped.count.scene_director_last_timeout_other'),
    },
    ica_update_all_confirm: {
        zero: translate => translate('Update ${0} agents to their latest templates? Your companion settings, context choices, enabled state, pin, order and profile overrides will be kept.', 'scoped.count.ica_update_all_confirm_zero'),
        one: translate => translate('Update ${0} agent to its latest template? Your companion settings, context choices, enabled state, pin, order and profile overrides will be kept.', 'scoped.count.ica_update_all_confirm_one'),
        two: translate => translate('Update ${0} agents to their latest templates? Your companion settings, context choices, enabled state, pin, order and profile overrides will be kept.', 'scoped.count.ica_update_all_confirm_two'),
        few: translate => translate('Update ${0} agents to their latest templates? Your companion settings, context choices, enabled state, pin, order and profile overrides will be kept.', 'scoped.count.ica_update_all_confirm_few'),
        many: translate => translate('Update ${0} agents to their latest templates? Your companion settings, context choices, enabled state, pin, order and profile overrides will be kept.', 'scoped.count.ica_update_all_confirm_many'),
        other: translate => translate('Update ${0} agents to their latest templates? Your companion settings, context choices, enabled state, pin, order and profile overrides will be kept.', 'scoped.count.ica_update_all_confirm_other'),
    },
    ica_update_all_title: {
        zero: translate => translate('Update ${0} agents that have a newer version', 'scoped.count.ica_update_all_title_zero'),
        one: translate => translate('Update ${0} agent that has a newer version', 'scoped.count.ica_update_all_title_one'),
        two: translate => translate('Update ${0} agents that have a newer version', 'scoped.count.ica_update_all_title_two'),
        few: translate => translate('Update ${0} agents that have a newer version', 'scoped.count.ica_update_all_title_few'),
        many: translate => translate('Update ${0} agents that have a newer version', 'scoped.count.ica_update_all_title_many'),
        other: translate => translate('Update ${0} agents that have a newer version', 'scoped.count.ica_update_all_title_other'),
    },
    scratchpad_review_all: {
        zero: translate => translate('Review all ${0} changes', 'scoped.count.scratchpad_review_all_zero'),
        one: translate => translate('Review ${0} open change', 'scoped.count.scratchpad_review_all_one'),
        two: translate => translate('Review all ${0} changes', 'scoped.count.scratchpad_review_all_two'),
        few: translate => translate('Review all ${0} changes', 'scoped.count.scratchpad_review_all_few'),
        many: translate => translate('Review all ${0} changes', 'scoped.count.scratchpad_review_all_many'),
        other: translate => translate('Review all ${0} changes', 'scoped.count.scratchpad_review_all_other'),
    },
    scratchpad_review: {
        zero: translate => translate('Review ${0} changes', 'scoped.count.scratchpad_review_zero'),
        one: translate => translate('Review ${0} change', 'scoped.count.scratchpad_review_one'),
        two: translate => translate('Review ${0} changes', 'scoped.count.scratchpad_review_two'),
        few: translate => translate('Review ${0} changes', 'scoped.count.scratchpad_review_few'),
        many: translate => translate('Review ${0} changes', 'scoped.count.scratchpad_review_many'),
        other: translate => translate('Review ${0} changes', 'scoped.count.scratchpad_review_other'),
    },
    scratchpad_summary_coverage: {
        zero: translate => translate('Covers ${0} earlier messages. Checked against the conversation before each use; rebuilt if those messages change.', 'scoped.count.scratchpad_summary_coverage_zero'),
        one: translate => translate('Covers ${0} earlier message. Checked against the conversation before each use; rebuilt if that message changes.', 'scoped.count.scratchpad_summary_coverage_one'),
        two: translate => translate('Covers ${0} earlier messages. Checked against the conversation before each use; rebuilt if those messages change.', 'scoped.count.scratchpad_summary_coverage_two'),
        few: translate => translate('Covers ${0} earlier messages. Checked against the conversation before each use; rebuilt if those messages change.', 'scoped.count.scratchpad_summary_coverage_few'),
        many: translate => translate('Covers ${0} earlier messages. Checked against the conversation before each use; rebuilt if those messages change.', 'scoped.count.scratchpad_summary_coverage_many'),
        other: translate => translate('Covers ${0} earlier messages. Checked against the conversation before each use; rebuilt if those messages change.', 'scoped.count.scratchpad_summary_coverage_other'),
    },
    scratchpad_other_matches_truncated: {
        zero: translate => translate('Showing the ${0} most recent matches in your other lists. Narrow the search to see the rest.', 'scoped.count.scratchpad_other_matches_truncated_zero'),
        one: translate => translate('Showing ${0} match from your other lists, starting with the most recent. Narrow the search to see the rest.', 'scoped.count.scratchpad_other_matches_truncated_one'),
        two: translate => translate('Showing the ${0} most recent matches in your other lists. Narrow the search to see the rest.', 'scoped.count.scratchpad_other_matches_truncated_two'),
        few: translate => translate('Showing the ${0} most recent matches in your other lists. Narrow the search to see the rest.', 'scoped.count.scratchpad_other_matches_truncated_few'),
        many: translate => translate('Showing the ${0} most recent matches in your other lists. Narrow the search to see the rest.', 'scoped.count.scratchpad_other_matches_truncated_many'),
        other: translate => translate('Showing the ${0} most recent matches in your other lists. Narrow the search to see the rest.', 'scoped.count.scratchpad_other_matches_truncated_other'),
    },
    scratchpad_share_depth: {
        zero: translate => translate('Reads ${0} recent messages instead of ${1}.', 'scoped.count.scratchpad_share_depth_zero'),
        one: translate => translate('Reads ${0} recent message instead of ${1}.', 'scoped.count.scratchpad_share_depth_one'),
        two: translate => translate('Reads ${0} recent messages instead of ${1}.', 'scoped.count.scratchpad_share_depth_two'),
        few: translate => translate('Reads ${0} recent messages instead of ${1}.', 'scoped.count.scratchpad_share_depth_few'),
        many: translate => translate('Reads ${0} recent messages instead of ${1}.', 'scoped.count.scratchpad_share_depth_many'),
        other: translate => translate('Reads ${0} recent messages instead of ${1}.', 'scoped.count.scratchpad_share_depth_other'),
    },
    scratchpad_unsaved_changes: {
        zero: translate => translate('${0} changes were not saved', 'scoped.count.scratchpad_unsaved_changes_zero'),
        one: translate => translate('${0} change was not saved', 'scoped.count.scratchpad_unsaved_changes_one'),
        two: translate => translate('${0} changes were not saved', 'scoped.count.scratchpad_unsaved_changes_two'),
        few: translate => translate('${0} changes were not saved', 'scoped.count.scratchpad_unsaved_changes_few'),
        many: translate => translate('${0} changes were not saved', 'scoped.count.scratchpad_unsaved_changes_many'),
        other: translate => translate('${0} changes were not saved', 'scoped.count.scratchpad_unsaved_changes_other'),
    },
    scratchpad_notes: {
        zero: translate => translate('${0} notes', 'scoped.count.scratchpad_notes_zero'),
        one: translate => translate('${0} note', 'scoped.count.scratchpad_notes_one'),
        two: translate => translate('${0} notes', 'scoped.count.scratchpad_notes_two'),
        few: translate => translate('${0} notes', 'scoped.count.scratchpad_notes_few'),
        many: translate => translate('${0} notes', 'scoped.count.scratchpad_notes_many'),
        other: translate => translate('${0} notes', 'scoped.count.scratchpad_notes_other'),
    },
    scratchpad_other_matches: {
        zero: translate => translate('${0} matches in your other lists.', 'scoped.count.scratchpad_other_matches_zero'),
        one: translate => translate('${0} match in your other lists.', 'scoped.count.scratchpad_other_matches_one'),
        two: translate => translate('${0} matches in your other lists.', 'scoped.count.scratchpad_other_matches_two'),
        few: translate => translate('${0} matches in your other lists.', 'scoped.count.scratchpad_other_matches_few'),
        many: translate => translate('${0} matches in your other lists.', 'scoped.count.scratchpad_other_matches_many'),
        other: translate => translate('${0} matches in your other lists.', 'scoped.count.scratchpad_other_matches_other'),
    },
    catelier_remove_greetings: {
        zero: translate => translate('Removes all ${0} alternate greetings.', 'scoped.count.catelier_remove_greetings_zero'),
        one: translate => translate('Removes ${0} alternate greeting.', 'scoped.count.catelier_remove_greetings_one'),
        two: translate => translate('Removes all ${0} alternate greetings.', 'scoped.count.catelier_remove_greetings_two'),
        few: translate => translate('Removes all ${0} alternate greetings.', 'scoped.count.catelier_remove_greetings_few'),
        many: translate => translate('Removes all ${0} alternate greetings.', 'scoped.count.catelier_remove_greetings_many'),
        other: translate => translate('Removes all ${0} alternate greetings.', 'scoped.count.catelier_remove_greetings_other'),
    },
    catelier_purrks: {
        zero: translate => translate('${0} Purrks', 'scoped.count.catelier_purrks_zero'),
        one: translate => translate('${0} Purrk', 'scoped.count.catelier_purrks_one'),
        two: translate => translate('${0} Purrks', 'scoped.count.catelier_purrks_two'),
        few: translate => translate('${0} Purrks', 'scoped.count.catelier_purrks_few'),
        many: translate => translate('${0} Purrks', 'scoped.count.catelier_purrks_many'),
        other: translate => translate('${0} Purrks', 'scoped.count.catelier_purrks_other'),
    },
    catelier_web_found: {
        zero: translate => translate('Searched the web: ${0} results found. Writing…', 'scoped.count.catelier_web_found_zero'),
        one: translate => translate('Searched the web: ${0} result found. Writing…', 'scoped.count.catelier_web_found_one'),
        two: translate => translate('Searched the web: ${0} results found. Writing…', 'scoped.count.catelier_web_found_two'),
        few: translate => translate('Searched the web: ${0} results found. Writing…', 'scoped.count.catelier_web_found_few'),
        many: translate => translate('Searched the web: ${0} results found. Writing…', 'scoped.count.catelier_web_found_many'),
        other: translate => translate('Searched the web: ${0} results found. Writing…', 'scoped.count.catelier_web_found_other'),
    },
    catelier_web_reused: {
        zero: translate => translate('Using the ${0} web results gathered for this proposal.', 'scoped.count.catelier_web_reused_zero'),
        one: translate => translate('Using the ${0} web result gathered for this proposal.', 'scoped.count.catelier_web_reused_one'),
        two: translate => translate('Using the ${0} web results gathered for this proposal.', 'scoped.count.catelier_web_reused_two'),
        few: translate => translate('Using the ${0} web results gathered for this proposal.', 'scoped.count.catelier_web_reused_few'),
        many: translate => translate('Using the ${0} web results gathered for this proposal.', 'scoped.count.catelier_web_reused_many'),
        other: translate => translate('Using the ${0} web results gathered for this proposal.', 'scoped.count.catelier_web_reused_other'),
    },
    catelier_lore_pulled: {
        zero: translate => translate('Checked lorebooks: pulled ${0} entries from ${1}.', 'scoped.count.catelier_lore_pulled_zero'),
        one: translate => translate('Checked lorebooks: pulled ${0} entry from ${1}.', 'scoped.count.catelier_lore_pulled_one'),
        two: translate => translate('Checked lorebooks: pulled ${0} entries from ${1}.', 'scoped.count.catelier_lore_pulled_two'),
        few: translate => translate('Checked lorebooks: pulled ${0} entries from ${1}.', 'scoped.count.catelier_lore_pulled_few'),
        many: translate => translate('Checked lorebooks: pulled ${0} entries from ${1}.', 'scoped.count.catelier_lore_pulled_many'),
        other: translate => translate('Checked lorebooks: pulled ${0} entries from ${1}.', 'scoped.count.catelier_lore_pulled_other'),
    },
    catelier_library_books: {
        zero: translate => translate('${0} library lorebooks', 'scoped.count.catelier_library_books_zero'),
        one: translate => translate('${0} library lorebook', 'scoped.count.catelier_library_books_one'),
        two: translate => translate('${0} library lorebooks', 'scoped.count.catelier_library_books_two'),
        few: translate => translate('${0} library lorebooks', 'scoped.count.catelier_library_books_few'),
        many: translate => translate('${0} library lorebooks', 'scoped.count.catelier_library_books_many'),
        other: translate => translate('${0} library lorebooks', 'scoped.count.catelier_library_books_other'),
    },
    catelier_entry_changes: {
        zero: translate => translate('${0} entry changes to review', 'scoped.count.catelier_entry_changes_zero'),
        one: translate => translate('${0} entry change to review', 'scoped.count.catelier_entry_changes_one'),
        two: translate => translate('${0} entry changes to review', 'scoped.count.catelier_entry_changes_two'),
        few: translate => translate('${0} entry changes to review', 'scoped.count.catelier_entry_changes_few'),
        many: translate => translate('${0} entry changes to review', 'scoped.count.catelier_entry_changes_many'),
        other: translate => translate('${0} entry changes to review', 'scoped.count.catelier_entry_changes_other'),
    },
    catelier_regex_matches: {
        zero: translate => translate('${0} matches. Static preview: macros, trim strings and live chat settings are not evaluated.', 'scoped.count.catelier_regex_matches_zero'),
        one: translate => translate('${0} match. Static preview: macros, trim strings and live chat settings are not evaluated.', 'scoped.count.catelier_regex_matches_one'),
        two: translate => translate('${0} matches. Static preview: macros, trim strings and live chat settings are not evaluated.', 'scoped.count.catelier_regex_matches_two'),
        few: translate => translate('${0} matches. Static preview: macros, trim strings and live chat settings are not evaluated.', 'scoped.count.catelier_regex_matches_few'),
        many: translate => translate('${0} matches. Static preview: macros, trim strings and live chat settings are not evaluated.', 'scoped.count.catelier_regex_matches_many'),
        other: translate => translate('${0} matches. Static preview: macros, trim strings and live chat settings are not evaluated.', 'scoped.count.catelier_regex_matches_other'),
    },
    qig_active_group_characters: {
        zero: translate => translate('${0} active characters in group context', 'scoped.count.qig_active_group_characters_zero'),
        one: translate => translate('${0} active character in group context', 'scoped.count.qig_active_group_characters_one'),
        two: translate => translate('${0} active characters in group context', 'scoped.count.qig_active_group_characters_two'),
        few: translate => translate('${0} active characters in group context', 'scoped.count.qig_active_group_characters_few'),
        many: translate => translate('${0} active characters in group context', 'scoped.count.qig_active_group_characters_many'),
        other: translate => translate('${0} active characters in group context', 'scoped.count.qig_active_group_characters_other'),
    },
    tags_confirm_delete: {
        zero: translate => translate('Delete ${0} tags (${1})? Their assignments are removed too, and Undo stays available in this window.', 'scoped.count.tags_confirm_delete_zero'),
        one: translate => translate('Delete ${0} tag (${1})? Its assignments are removed too, and Undo stays available in this window.', 'scoped.count.tags_confirm_delete_one'),
        two: translate => translate('Delete ${0} tags (${1})? Their assignments are removed too, and Undo stays available in this window.', 'scoped.count.tags_confirm_delete_two'),
        few: translate => translate('Delete ${0} tags (${1})? Their assignments are removed too, and Undo stays available in this window.', 'scoped.count.tags_confirm_delete_few'),
        many: translate => translate('Delete ${0} tags (${1})? Their assignments are removed too, and Undo stays available in this window.', 'scoped.count.tags_confirm_delete_many'),
        other: translate => translate('Delete ${0} tags (${1})? Their assignments are removed too, and Undo stays available in this window.', 'scoped.count.tags_confirm_delete_other'),
    },
    janny_retry: {
        zero: translate => translate('in ${0} seconds', 'scoped.count.janny_retry_zero'),
        one: translate => translate('in ${0} second', 'scoped.count.janny_retry_one'),
        two: translate => translate('in ${0} seconds', 'scoped.count.janny_retry_two'),
        few: translate => translate('in ${0} seconds', 'scoped.count.janny_retry_few'),
        many: translate => translate('in ${0} seconds', 'scoped.count.janny_retry_many'),
        other: translate => translate('in ${0} seconds', 'scoped.count.janny_retry_other'),
    },
    folder_character_count: {
        zero: translate => translate('${0} characters', 'scoped.count.folder_character_count_zero'),
        one: translate => translate('${0} character', 'scoped.count.folder_character_count_one'),
        two: translate => translate('${0} characters', 'scoped.count.folder_character_count_two'),
        few: translate => translate('${0} characters', 'scoped.count.folder_character_count_few'),
        many: translate => translate('${0} characters', 'scoped.count.folder_character_count_many'),
        other: translate => translate('${0} characters', 'scoped.count.folder_character_count_other'),
    },
    macro_forget_chat_values: {
        zero: translate => translate('Forget all ${0} saved values in this chat?', 'scoped.count.macro_forget_chat_values_zero'),
        one: translate => translate('Forget ${0} saved value in this chat?', 'scoped.count.macro_forget_chat_values_one'),
        two: translate => translate('Forget all ${0} saved values in this chat?', 'scoped.count.macro_forget_chat_values_two'),
        few: translate => translate('Forget all ${0} saved values in this chat?', 'scoped.count.macro_forget_chat_values_few'),
        many: translate => translate('Forget all ${0} saved values in this chat?', 'scoped.count.macro_forget_chat_values_many'),
        other: translate => translate('Forget all ${0} saved values in this chat?', 'scoped.count.macro_forget_chat_values_other'),
    },
    miso_apply_settings: {
        zero: translate => translate('Apply ${0} settings', 'scoped.count.miso_apply_settings_zero'),
        one: translate => translate('Apply ${0} setting', 'scoped.count.miso_apply_settings_one'),
        two: translate => translate('Apply ${0} settings', 'scoped.count.miso_apply_settings_two'),
        few: translate => translate('Apply ${0} settings', 'scoped.count.miso_apply_settings_few'),
        many: translate => translate('Apply ${0} settings', 'scoped.count.miso_apply_settings_many'),
        other: translate => translate('Apply ${0} settings', 'scoped.count.miso_apply_settings_other'),
    },
    miso_applying_settings: {
        zero: translate => translate('Applying ${0} settings…', 'scoped.count.miso_applying_settings_zero'),
        one: translate => translate('Applying ${0} setting…', 'scoped.count.miso_applying_settings_one'),
        two: translate => translate('Applying ${0} settings…', 'scoped.count.miso_applying_settings_two'),
        few: translate => translate('Applying ${0} settings…', 'scoped.count.miso_applying_settings_few'),
        many: translate => translate('Applying ${0} settings…', 'scoped.count.miso_applying_settings_many'),
        other: translate => translate('Applying ${0} settings…', 'scoped.count.miso_applying_settings_other'),
    },
    miso_restoring_settings: {
        zero: translate => translate('Putting ${0} settings back…', 'scoped.count.miso_restoring_settings_zero'),
        one: translate => translate('Putting ${0} setting back…', 'scoped.count.miso_restoring_settings_one'),
        two: translate => translate('Putting ${0} settings back…', 'scoped.count.miso_restoring_settings_two'),
        few: translate => translate('Putting ${0} settings back…', 'scoped.count.miso_restoring_settings_few'),
        many: translate => translate('Putting ${0} settings back…', 'scoped.count.miso_restoring_settings_many'),
        other: translate => translate('Putting ${0} settings back…', 'scoped.count.miso_restoring_settings_other'),
    },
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
    hidden_matches: {
        zero: translate => translate('${0} hidden matches', 'scoped.count.hidden_matches_zero'),
        one: translate => translate('${0} hidden match', 'scoped.count.hidden_matches_one'),
        two: translate => translate('${0} hidden matches', 'scoped.count.hidden_matches_two'),
        few: translate => translate('${0} hidden matches', 'scoped.count.hidden_matches_few'),
        many: translate => translate('${0} hidden matches', 'scoped.count.hidden_matches_many'),
        other: translate => translate('${0} hidden matches', 'scoped.count.hidden_matches_other'),
    },
    settings_found: {
        zero: translate => translate('${0} settings found', 'scoped.count.settings_found_zero'),
        one: translate => translate('${0} setting found', 'scoped.count.settings_found_one'),
        two: translate => translate('${0} settings found', 'scoped.count.settings_found_two'),
        few: translate => translate('${0} settings found', 'scoped.count.settings_found_few'),
        many: translate => translate('${0} settings found', 'scoped.count.settings_found_many'),
        other: translate => translate('${0} settings found', 'scoped.count.settings_found_other'),
    },
    extensions_built_in: {
        zero: translate => translate('${0} built-in extensions', 'scoped.count.extensions_built_in_zero'),
        one: translate => translate('${0} built-in extension', 'scoped.count.extensions_built_in_one'),
        two: translate => translate('${0} built-in extensions', 'scoped.count.extensions_built_in_two'),
        few: translate => translate('${0} built-in extensions', 'scoped.count.extensions_built_in_few'),
        many: translate => translate('${0} built-in extensions', 'scoped.count.extensions_built_in_many'),
        other: translate => translate('${0} built-in extensions', 'scoped.count.extensions_built_in_other'),
    },
    extensions_third_party: {
        zero: translate => translate('${0} third-party extensions', 'scoped.count.extensions_third_party_zero'),
        one: translate => translate('${0} third-party extension', 'scoped.count.extensions_third_party_one'),
        two: translate => translate('${0} third-party extensions', 'scoped.count.extensions_third_party_two'),
        few: translate => translate('${0} third-party extensions', 'scoped.count.extensions_third_party_few'),
        many: translate => translate('${0} third-party extensions', 'scoped.count.extensions_third_party_many'),
        other: translate => translate('${0} third-party extensions', 'scoped.count.extensions_third_party_other'),
    },
    new_changes: {
        zero: translate => translate('${0} new changes. Open Server to update.', 'scoped.count.new_changes_zero'),
        one: translate => translate('${0} new change. Open Server to update.', 'scoped.count.new_changes_one'),
        two: translate => translate('${0} new changes. Open Server to update.', 'scoped.count.new_changes_two'),
        few: translate => translate('${0} new changes. Open Server to update.', 'scoped.count.new_changes_few'),
        many: translate => translate('${0} new changes. Open Server to update.', 'scoped.count.new_changes_many'),
        other: translate => translate('${0} new changes. Open Server to update.', 'scoped.count.new_changes_other'),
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
    recovery_files_checked: {
        zero: translate => translate('${0} protected files checked.', 'scoped.count.recovery_files_checked_zero'),
        one: translate => translate('${0} protected file checked.', 'scoped.count.recovery_files_checked_one'),
        two: translate => translate('${0} protected files checked.', 'scoped.count.recovery_files_checked_two'),
        few: translate => translate('${0} protected files checked.', 'scoped.count.recovery_files_checked_few'),
        many: translate => translate('${0} protected files checked.', 'scoped.count.recovery_files_checked_many'),
        other: translate => translate('${0} protected files checked.', 'scoped.count.recovery_files_checked_other'),
    },
    recovery_changed: {
        zero: translate => translate('${0} changed outside Neconyan.', 'scoped.count.recovery_changed_zero'),
        one: translate => translate('${0} changed outside Neconyan.', 'scoped.count.recovery_changed_one'),
        two: translate => translate('${0} changed outside Neconyan.', 'scoped.count.recovery_changed_two'),
        few: translate => translate('${0} changed outside Neconyan.', 'scoped.count.recovery_changed_few'),
        many: translate => translate('${0} changed outside Neconyan.', 'scoped.count.recovery_changed_many'),
        other: translate => translate('${0} changed outside Neconyan.', 'scoped.count.recovery_changed_other'),
    },
    recovery_need_attention: {
        zero: translate => translate('${0} need attention.', 'scoped.count.recovery_need_attention_zero'),
        one: translate => translate('${0} needs attention.', 'scoped.count.recovery_need_attention_one'),
        two: translate => translate('${0} need attention.', 'scoped.count.recovery_need_attention_two'),
        few: translate => translate('${0} need attention.', 'scoped.count.recovery_need_attention_few'),
        many: translate => translate('${0} need attention.', 'scoped.count.recovery_need_attention_many'),
        other: translate => translate('${0} need attention.', 'scoped.count.recovery_need_attention_other'),
    },
    recovery_unchanged: {
        zero: translate => translate('${0} unchanged.', 'scoped.count.recovery_unchanged_zero'),
        one: translate => translate('${0} unchanged.', 'scoped.count.recovery_unchanged_one'),
        two: translate => translate('${0} unchanged.', 'scoped.count.recovery_unchanged_two'),
        few: translate => translate('${0} unchanged.', 'scoped.count.recovery_unchanged_few'),
        many: translate => translate('${0} unchanged.', 'scoped.count.recovery_unchanged_many'),
        other: translate => translate('${0} unchanged.', 'scoped.count.recovery_unchanged_other'),
    },
    recovery_untracked: {
        zero: translate => translate('${0} not tracked yet, so they open normally.', 'scoped.count.recovery_untracked_zero'),
        one: translate => translate('${0} not tracked yet, so it opens normally.', 'scoped.count.recovery_untracked_one'),
        two: translate => translate('${0} not tracked yet, so they open normally.', 'scoped.count.recovery_untracked_two'),
        few: translate => translate('${0} not tracked yet, so they open normally.', 'scoped.count.recovery_untracked_few'),
        many: translate => translate('${0} not tracked yet, so they open normally.', 'scoped.count.recovery_untracked_many'),
        other: translate => translate('${0} not tracked yet, so they open normally.', 'scoped.count.recovery_untracked_other'),
    },
    recovery_can_repair: {
        zero: translate => translate('Review finished. ${0} files can be repaired.', 'scoped.count.recovery_can_repair_zero'),
        one: translate => translate('Review finished. ${0} file can be repaired.', 'scoped.count.recovery_can_repair_one'),
        two: translate => translate('Review finished. ${0} files can be repaired.', 'scoped.count.recovery_can_repair_two'),
        few: translate => translate('Review finished. ${0} files can be repaired.', 'scoped.count.recovery_can_repair_few'),
        many: translate => translate('Review finished. ${0} files can be repaired.', 'scoped.count.recovery_can_repair_many'),
        other: translate => translate('Review finished. ${0} files can be repaired.', 'scoped.count.recovery_can_repair_other'),
    },
    recovery_question: {
        zero: translate => translate('Repair ${0} files?', 'scoped.count.recovery_question_zero'),
        one: translate => translate('Repair ${0} file?', 'scoped.count.recovery_question_one'),
        two: translate => translate('Repair ${0} files?', 'scoped.count.recovery_question_two'),
        few: translate => translate('Repair ${0} files?', 'scoped.count.recovery_question_few'),
        many: translate => translate('Repair ${0} files?', 'scoped.count.recovery_question_many'),
        other: translate => translate('Repair ${0} files?', 'scoped.count.recovery_question_other'),
    },
    recovery_button: {
        zero: translate => translate('Repair ${0} files', 'scoped.count.recovery_button_zero'),
        one: translate => translate('Repair ${0} file', 'scoped.count.recovery_button_one'),
        two: translate => translate('Repair ${0} files', 'scoped.count.recovery_button_two'),
        few: translate => translate('Repair ${0} files', 'scoped.count.recovery_button_few'),
        many: translate => translate('Repair ${0} files', 'scoped.count.recovery_button_many'),
        other: translate => translate('Repair ${0} files', 'scoped.count.recovery_button_other'),
    },
    recovery_backing_up: {
        zero: translate => translate('Backing up ${0} files and repairing them...', 'scoped.count.recovery_backing_up_zero'),
        one: translate => translate('Backing up ${0} file and repairing it...', 'scoped.count.recovery_backing_up_one'),
        two: translate => translate('Backing up ${0} files and repairing them...', 'scoped.count.recovery_backing_up_two'),
        few: translate => translate('Backing up ${0} files and repairing them...', 'scoped.count.recovery_backing_up_few'),
        many: translate => translate('Backing up ${0} files and repairing them...', 'scoped.count.recovery_backing_up_many'),
        other: translate => translate('Backing up ${0} files and repairing them...', 'scoped.count.recovery_backing_up_other'),
    },
    recovery_repaired: {
        zero: translate => translate('Repaired ${0} files', 'scoped.count.recovery_repaired_zero'),
        one: translate => translate('Repaired ${0} file', 'scoped.count.recovery_repaired_one'),
        two: translate => translate('Repaired ${0} files', 'scoped.count.recovery_repaired_two'),
        few: translate => translate('Repaired ${0} files', 'scoped.count.recovery_repaired_few'),
        many: translate => translate('Repaired ${0} files', 'scoped.count.recovery_repaired_many'),
        other: translate => translate('Repaired ${0} files', 'scoped.count.recovery_repaired_other'),
    },
    recovery_leave_out: {
        zero: translate => translate('Repair will leave out these ${0} files and keep them unchanged on disk:', 'scoped.count.recovery_leave_out_zero'),
        one: translate => translate('Repair will leave out this file and keep it unchanged on disk:', 'scoped.count.recovery_leave_out_one'),
        two: translate => translate('Repair will leave out these ${0} files and keep them unchanged on disk:', 'scoped.count.recovery_leave_out_two'),
        few: translate => translate('Repair will leave out these ${0} files and keep them unchanged on disk:', 'scoped.count.recovery_leave_out_few'),
        many: translate => translate('Repair will leave out these ${0} files and keep them unchanged on disk:', 'scoped.count.recovery_leave_out_many'),
        other: translate => translate('Repair will leave out these ${0} files and keep them unchanged on disk:', 'scoped.count.recovery_leave_out_other'),
    },
    recovery_left_out: {
        zero: translate => translate('${0} files were left out. Fix them, then check and repair again to include them.', 'scoped.count.recovery_left_out_zero'),
        one: translate => translate('${0} file was left out. Fix it, then check and repair again to include it.', 'scoped.count.recovery_left_out_one'),
        two: translate => translate('${0} files were left out. Fix them, then check and repair again to include them.', 'scoped.count.recovery_left_out_two'),
        few: translate => translate('${0} files were left out. Fix them, then check and repair again to include them.', 'scoped.count.recovery_left_out_few'),
        many: translate => translate('${0} files were left out. Fix them, then check and repair again to include them.', 'scoped.count.recovery_left_out_many'),
        other: translate => translate('${0} files were left out. Fix them, then check and repair again to include them.', 'scoped.count.recovery_left_out_other'),
    },
    tool_steps_hidden: {
        zero: translate => translate('${0} steps hidden', 'scoped.count.tool_steps_hidden_zero'),
        one: translate => translate('${0} step hidden', 'scoped.count.tool_steps_hidden_one'),
        two: translate => translate('${0} steps hidden', 'scoped.count.tool_steps_hidden_two'),
        few: translate => translate('${0} steps hidden', 'scoped.count.tool_steps_hidden_few'),
        many: translate => translate('${0} steps hidden', 'scoped.count.tool_steps_hidden_many'),
        other: translate => translate('${0} steps hidden', 'scoped.count.tool_steps_hidden_other'),
    },
    natural_up_to_entries: {
        zero: translate => translate('up to ${0} entries', 'scoped.count.natural_up_to_entries_zero'),
        one: translate => translate('up to ${0} entry', 'scoped.count.natural_up_to_entries_one'),
        two: translate => translate('up to ${0} entries', 'scoped.count.natural_up_to_entries_two'),
        few: translate => translate('up to ${0} entries', 'scoped.count.natural_up_to_entries_few'),
        many: translate => translate('up to ${0} entries', 'scoped.count.natural_up_to_entries_many'),
        other: translate => translate('up to ${0} entries', 'scoped.count.natural_up_to_entries_other'),
    },
    preset_prompts_updated: {
        zero: translate => translate('${0} prompts updated', 'scoped.count.preset_prompts_updated_zero'),
        one: translate => translate('${0} prompt updated', 'scoped.count.preset_prompts_updated_one'),
        two: translate => translate('${0} prompts updated', 'scoped.count.preset_prompts_updated_two'),
        few: translate => translate('${0} prompts updated', 'scoped.count.preset_prompts_updated_few'),
        many: translate => translate('${0} prompts updated', 'scoped.count.preset_prompts_updated_many'),
        other: translate => translate('${0} prompts updated', 'scoped.count.preset_prompts_updated_other'),
    },
    preset_prompts_added: {
        zero: translate => translate('${0} prompts added', 'scoped.count.preset_prompts_added_zero'),
        one: translate => translate('${0} prompt added', 'scoped.count.preset_prompts_added_one'),
        two: translate => translate('${0} prompts added', 'scoped.count.preset_prompts_added_two'),
        few: translate => translate('${0} prompts added', 'scoped.count.preset_prompts_added_few'),
        many: translate => translate('${0} prompts added', 'scoped.count.preset_prompts_added_many'),
        other: translate => translate('${0} prompts added', 'scoped.count.preset_prompts_added_other'),
    },
    preset_added: {
        zero: translate => translate('${0} added', 'scoped.count.preset_added_zero'),
        one: translate => translate('${0} added', 'scoped.count.preset_added_one'),
        two: translate => translate('${0} added', 'scoped.count.preset_added_two'),
        few: translate => translate('${0} added', 'scoped.count.preset_added_few'),
        many: translate => translate('${0} added', 'scoped.count.preset_added_many'),
        other: translate => translate('${0} added', 'scoped.count.preset_added_other'),
    },
    preset_prompts_removed: {
        zero: translate => translate('${0} prompts removed', 'scoped.count.preset_prompts_removed_zero'),
        one: translate => translate('${0} prompt removed', 'scoped.count.preset_prompts_removed_one'),
        two: translate => translate('${0} prompts removed', 'scoped.count.preset_prompts_removed_two'),
        few: translate => translate('${0} prompts removed', 'scoped.count.preset_prompts_removed_few'),
        many: translate => translate('${0} prompts removed', 'scoped.count.preset_prompts_removed_many'),
        other: translate => translate('${0} prompts removed', 'scoped.count.preset_prompts_removed_other'),
    },
    preset_removed: {
        zero: translate => translate('${0} removed', 'scoped.count.preset_removed_zero'),
        one: translate => translate('${0} removed', 'scoped.count.preset_removed_one'),
        two: translate => translate('${0} removed', 'scoped.count.preset_removed_two'),
        few: translate => translate('${0} removed', 'scoped.count.preset_removed_few'),
        many: translate => translate('${0} removed', 'scoped.count.preset_removed_many'),
        other: translate => translate('${0} removed', 'scoped.count.preset_removed_other'),
    },
    preset_rows_move: {
        zero: translate => translate('The ${1} ${2} rows become one ${2} prompt.', 'scoped.count.preset_rows_move_zero'),
        one: translate => translate('One row moves into the ${2} prompt.', 'scoped.count.preset_rows_move_one'),
        two: translate => translate('The ${1} ${2} rows become one ${2} prompt.', 'scoped.count.preset_rows_move_two'),
        few: translate => translate('The ${1} ${2} rows become one ${2} prompt.', 'scoped.count.preset_rows_move_few'),
        many: translate => translate('The ${1} ${2} rows become one ${2} prompt.', 'scoped.count.preset_rows_move_many'),
        other: translate => translate('The ${1} ${2} rows become one ${2} prompt.', 'scoped.count.preset_rows_move_other'),
    },
    preset_settings_changed: {
        zero: translate => translate('${0} settings changed.', 'scoped.count.preset_settings_changed_zero'),
        one: translate => translate('${0} setting changed.', 'scoped.count.preset_settings_changed_one'),
        two: translate => translate('${0} settings changed.', 'scoped.count.preset_settings_changed_two'),
        few: translate => translate('${0} settings changed.', 'scoped.count.preset_settings_changed_few'),
        many: translate => translate('${0} settings changed.', 'scoped.count.preset_settings_changed_many'),
        other: translate => translate('${0} settings changed.', 'scoped.count.preset_settings_changed_other'),
    },
    preset_edited_prompts: {
        zero: translate => translate('${0} edited prompts', 'scoped.count.preset_edited_prompts_zero'),
        one: translate => translate('${0} edited prompt', 'scoped.count.preset_edited_prompts_one'),
        two: translate => translate('${0} edited prompts', 'scoped.count.preset_edited_prompts_two'),
        few: translate => translate('${0} edited prompts', 'scoped.count.preset_edited_prompts_few'),
        many: translate => translate('${0} edited prompts', 'scoped.count.preset_edited_prompts_many'),
        other: translate => translate('${0} edited prompts', 'scoped.count.preset_edited_prompts_other'),
    },
    preset_prompts_you_added: {
        zero: translate => translate('${0} prompts you added', 'scoped.count.preset_prompts_you_added_zero'),
        one: translate => translate('${0} prompt you added', 'scoped.count.preset_prompts_you_added_one'),
        two: translate => translate('${0} prompts you added', 'scoped.count.preset_prompts_you_added_two'),
        few: translate => translate('${0} prompts you added', 'scoped.count.preset_prompts_you_added_few'),
        many: translate => translate('${0} prompts you added', 'scoped.count.preset_prompts_you_added_many'),
        other: translate => translate('${0} prompts you added', 'scoped.count.preset_prompts_you_added_other'),
    },
    preset_prompts_you_removed: {
        zero: translate => translate('${0} prompts you removed', 'scoped.count.preset_prompts_you_removed_zero'),
        one: translate => translate('${0} prompt you removed', 'scoped.count.preset_prompts_you_removed_one'),
        two: translate => translate('${0} prompts you removed', 'scoped.count.preset_prompts_you_removed_two'),
        few: translate => translate('${0} prompts you removed', 'scoped.count.preset_prompts_you_removed_few'),
        many: translate => translate('${0} prompts you removed', 'scoped.count.preset_prompts_you_removed_many'),
        other: translate => translate('${0} prompts you removed', 'scoped.count.preset_prompts_you_removed_other'),
    },
    preset_you_removed: {
        zero: translate => translate('${0} you removed', 'scoped.count.preset_you_removed_zero'),
        one: translate => translate('${0} you removed', 'scoped.count.preset_you_removed_one'),
        two: translate => translate('${0} you removed', 'scoped.count.preset_you_removed_two'),
        few: translate => translate('${0} you removed', 'scoped.count.preset_you_removed_few'),
        many: translate => translate('${0} you removed', 'scoped.count.preset_you_removed_many'),
        other: translate => translate('${0} you removed', 'scoped.count.preset_you_removed_other'),
    },
    preset_switches: {
        zero: translate => translate('${0} switches', 'scoped.count.preset_switches_zero'),
        one: translate => translate('${0} switch', 'scoped.count.preset_switches_one'),
        two: translate => translate('${0} switches', 'scoped.count.preset_switches_two'),
        few: translate => translate('${0} switches', 'scoped.count.preset_switches_few'),
        many: translate => translate('${0} switches', 'scoped.count.preset_switches_many'),
        other: translate => translate('${0} switches', 'scoped.count.preset_switches_other'),
    },
    preset_settings: {
        zero: translate => translate('${0} settings', 'scoped.count.preset_settings_zero'),
        one: translate => translate('${0} setting', 'scoped.count.preset_settings_one'),
        two: translate => translate('${0} settings', 'scoped.count.preset_settings_two'),
        few: translate => translate('${0} settings', 'scoped.count.preset_settings_few'),
        many: translate => translate('${0} settings', 'scoped.count.preset_settings_many'),
        other: translate => translate('${0} settings', 'scoped.count.preset_settings_other'),
    },
    preset_prompt_tags: {
        zero: translate => translate('${0} prompt tags', 'scoped.count.preset_prompt_tags_zero'),
        one: translate => translate('${0} prompt tag', 'scoped.count.preset_prompt_tags_one'),
        two: translate => translate('${0} prompt tags', 'scoped.count.preset_prompt_tags_two'),
        few: translate => translate('${0} prompt tags', 'scoped.count.preset_prompt_tags_few'),
        many: translate => translate('${0} prompt tags', 'scoped.count.preset_prompt_tags_many'),
        other: translate => translate('${0} prompt tags', 'scoped.count.preset_prompt_tags_other'),
    },
    preset_pinned_prompts: {
        zero: translate => translate('${0} pinned prompts', 'scoped.count.preset_pinned_prompts_zero'),
        one: translate => translate('${0} pinned prompt', 'scoped.count.preset_pinned_prompts_one'),
        two: translate => translate('${0} pinned prompts', 'scoped.count.preset_pinned_prompts_two'),
        few: translate => translate('${0} pinned prompts', 'scoped.count.preset_pinned_prompts_few'),
        many: translate => translate('${0} pinned prompts', 'scoped.count.preset_pinned_prompts_many'),
        other: translate => translate('${0} pinned prompts', 'scoped.count.preset_pinned_prompts_other'),
    },
    preset_prompts: {
        zero: translate => translate('${0} prompts', 'scoped.count.preset_prompts_zero'),
        one: translate => translate('${0} prompt', 'scoped.count.preset_prompts_one'),
        two: translate => translate('${0} prompts', 'scoped.count.preset_prompts_two'),
        few: translate => translate('${0} prompts', 'scoped.count.preset_prompts_few'),
        many: translate => translate('${0} prompts', 'scoped.count.preset_prompts_many'),
        other: translate => translate('${0} prompts', 'scoped.count.preset_prompts_other'),
    },
    preset_same_lines: {
        zero: translate => translate('You and ${1} changed the same lines.', 'scoped.count.preset_same_lines_zero'),
        one: translate => translate('You and ${1} changed the same line.', 'scoped.count.preset_same_lines_one'),
        two: translate => translate('You and ${1} changed the same lines.', 'scoped.count.preset_same_lines_two'),
        few: translate => translate('You and ${1} changed the same lines.', 'scoped.count.preset_same_lines_few'),
        many: translate => translate('You and ${1} changed the same lines.', 'scoped.count.preset_same_lines_many'),
        other: translate => translate('You and ${1} changed the same lines.', 'scoped.count.preset_same_lines_other'),
    },
    preset_now_options: {
        zero: translate => translate('${1} are now options inside ${2}.', 'scoped.count.preset_now_options_zero'),
        one: translate => translate('${1} is now an option inside ${2}.', 'scoped.count.preset_now_options_one'),
        two: translate => translate('${1} are now options inside ${2}.', 'scoped.count.preset_now_options_two'),
        few: translate => translate('${1} are now options inside ${2}.', 'scoped.count.preset_now_options_few'),
        many: translate => translate('${1} are now options inside ${2}.', 'scoped.count.preset_now_options_many'),
        other: translate => translate('${1} are now options inside ${2}.', 'scoped.count.preset_now_options_other'),
    },
    preset_stay_removed: {
        zero: translate => translate('${1} stay removed.', 'scoped.count.preset_stay_removed_zero'),
        one: translate => translate('${1} stays removed.', 'scoped.count.preset_stay_removed_one'),
        two: translate => translate('${1} stay removed.', 'scoped.count.preset_stay_removed_two'),
        few: translate => translate('${1} stay removed.', 'scoped.count.preset_stay_removed_few'),
        many: translate => translate('${1} stay removed.', 'scoped.count.preset_stay_removed_many'),
        other: translate => translate('${1} stay removed.', 'scoped.count.preset_stay_removed_other'),
    },
    preset_added_off: {
        zero: translate => translate('${0} prompts, added switched off so nothing new is sent until you switch them on.', 'scoped.count.preset_added_off_zero'),
        one: translate => translate('${0} prompt, added switched off so nothing new is sent until you switch it on.', 'scoped.count.preset_added_off_one'),
        two: translate => translate('${0} prompts, added switched off so nothing new is sent until you switch them on.', 'scoped.count.preset_added_off_two'),
        few: translate => translate('${0} prompts, added switched off so nothing new is sent until you switch them on.', 'scoped.count.preset_added_off_few'),
        many: translate => translate('${0} prompts, added switched off so nothing new is sent until you switch them on.', 'scoped.count.preset_added_off_many'),
        other: translate => translate('${0} prompts, added switched off so nothing new is sent until you switch them on.', 'scoped.count.preset_added_off_other'),
    },
    preset_kept: {
        zero: translate => translate('${0} prompts, kept.', 'scoped.count.preset_kept_zero'),
        one: translate => translate('${0} prompt, kept.', 'scoped.count.preset_kept_one'),
        two: translate => translate('${0} prompts, kept.', 'scoped.count.preset_kept_two'),
        few: translate => translate('${0} prompts, kept.', 'scoped.count.preset_kept_few'),
        many: translate => translate('${0} prompts, kept.', 'scoped.count.preset_kept_many'),
        other: translate => translate('${0} prompts, kept.', 'scoped.count.preset_kept_other'),
    },
    ica_latest_notes: {
        zero: translate => translate('Latest ${0}', 'scoped.count.ica_latest_notes_zero'),
        one: translate => translate('Latest ${0}', 'scoped.count.ica_latest_notes_one'),
        two: translate => translate('Latest ${0}', 'scoped.count.ica_latest_notes_two'),
        few: translate => translate('Latest ${0}', 'scoped.count.ica_latest_notes_few'),
        many: translate => translate('Latest ${0}', 'scoped.count.ica_latest_notes_many'),
        other: translate => translate('Latest ${0}', 'scoped.count.ica_latest_notes_other'),
    },
    library_copies: {
        zero: translate => translate('Copies ${0} pictures.', 'scoped.count.library_copies_zero'),
        one: translate => translate('Copies ${0} picture.', 'scoped.count.library_copies_one'),
        two: translate => translate('Copies ${0} pictures.', 'scoped.count.library_copies_two'),
        few: translate => translate('Copies ${0} pictures.', 'scoped.count.library_copies_few'),
        many: translate => translate('Copies ${0} pictures.', 'scoped.count.library_copies_many'),
        other: translate => translate('Copies ${0} pictures.', 'scoped.count.library_copies_other'),
    },
    library_keeps: {
        zero: translate => translate('Keeps ${0} that are already there.', 'scoped.count.library_keeps_zero'),
        one: translate => translate('Keeps ${0} that is already there.', 'scoped.count.library_keeps_one'),
        two: translate => translate('Keeps ${0} that are already there.', 'scoped.count.library_keeps_two'),
        few: translate => translate('Keeps ${0} that are already there.', 'scoped.count.library_keeps_few'),
        many: translate => translate('Keeps ${0} that are already there.', 'scoped.count.library_keeps_many'),
        other: translate => translate('Keeps ${0} that are already there.', 'scoped.count.library_keeps_other'),
    },
    library_faces_empty: {
        zero: translate => translate('${0} faces have no picture to copy.', 'scoped.count.library_faces_empty_zero'),
        one: translate => translate('${0} face has no picture to copy.', 'scoped.count.library_faces_empty_one'),
        two: translate => translate('${0} faces have no picture to copy.', 'scoped.count.library_faces_empty_two'),
        few: translate => translate('${0} faces have no picture to copy.', 'scoped.count.library_faces_empty_few'),
        many: translate => translate('${0} faces have no picture to copy.', 'scoped.count.library_faces_empty_many'),
        other: translate => translate('${0} faces have no picture to copy.', 'scoped.count.library_faces_empty_other'),
    },
    library_not_copied: {
        zero: translate => translate('${0} Library pictures are not copied.', 'scoped.count.library_not_copied_zero'),
        one: translate => translate('${0} Library picture is not copied.', 'scoped.count.library_not_copied_one'),
        two: translate => translate('${0} Library pictures are not copied.', 'scoped.count.library_not_copied_two'),
        few: translate => translate('${0} Library pictures are not copied.', 'scoped.count.library_not_copied_few'),
        many: translate => translate('${0} Library pictures are not copied.', 'scoped.count.library_not_copied_many'),
        other: translate => translate('${0} Library pictures are not copied.', 'scoped.count.library_not_copied_other'),
    },
    library_copy_button: {
        zero: translate => translate('Copy ${0} pictures', 'scoped.count.library_copy_button_zero'),
        one: translate => translate('Copy ${0} picture', 'scoped.count.library_copy_button_one'),
        two: translate => translate('Copy ${0} pictures', 'scoped.count.library_copy_button_two'),
        few: translate => translate('Copy ${0} pictures', 'scoped.count.library_copy_button_few'),
        many: translate => translate('Copy ${0} pictures', 'scoped.count.library_copy_button_many'),
        other: translate => translate('Copy ${0} pictures', 'scoped.count.library_copy_button_other'),
    },
    library_replace: {
        zero: translate => translate('Replace ${0} pictures of ${1}?', 'scoped.count.library_replace_zero'),
        one: translate => translate('Replace ${0} picture of ${1}?', 'scoped.count.library_replace_one'),
        two: translate => translate('Replace ${0} pictures of ${1}?', 'scoped.count.library_replace_two'),
        few: translate => translate('Replace ${0} pictures of ${1}?', 'scoped.count.library_replace_few'),
        many: translate => translate('Replace ${0} pictures of ${1}?', 'scoped.count.library_replace_many'),
        other: translate => translate('Replace ${0} pictures of ${1}?', 'scoped.count.library_replace_other'),
    },
    sprites_failed: {
        zero: translate => translate('${0} expressions failed.', 'scoped.count.sprites_failed_zero'),
        one: translate => translate('${0} expression failed.', 'scoped.count.sprites_failed_one'),
        two: translate => translate('${0} expressions failed.', 'scoped.count.sprites_failed_two'),
        few: translate => translate('${0} expressions failed.', 'scoped.count.sprites_failed_few'),
        many: translate => translate('${0} expressions failed.', 'scoped.count.sprites_failed_many'),
        other: translate => translate('${0} expressions failed.', 'scoped.count.sprites_failed_other'),
    },
    sprites_queued: {
        zero: translate => translate('Queued ${0} expressions. You can keep working while they draw.', 'scoped.count.sprites_queued_zero'),
        one: translate => translate('Queued ${0} expression. You can keep working while it draws.', 'scoped.count.sprites_queued_one'),
        two: translate => translate('Queued ${0} expressions. You can keep working while they draw.', 'scoped.count.sprites_queued_two'),
        few: translate => translate('Queued ${0} expressions. You can keep working while they draw.', 'scoped.count.sprites_queued_few'),
        many: translate => translate('Queued ${0} expressions. You can keep working while they draw.', 'scoped.count.sprites_queued_many'),
        other: translate => translate('Queued ${0} expressions. You can keep working while they draw.', 'scoped.count.sprites_queued_other'),
    },
    sprites_redraw: {
        zero: translate => translate('Redraw ${0} pictures of ${1}?', 'scoped.count.sprites_redraw_zero'),
        one: translate => translate('Redraw ${0} picture of ${1}?', 'scoped.count.sprites_redraw_one'),
        two: translate => translate('Redraw ${0} pictures of ${1}?', 'scoped.count.sprites_redraw_two'),
        few: translate => translate('Redraw ${0} pictures of ${1}?', 'scoped.count.sprites_redraw_few'),
        many: translate => translate('Redraw ${0} pictures of ${1}?', 'scoped.count.sprites_redraw_many'),
        other: translate => translate('Redraw ${0} pictures of ${1}?', 'scoped.count.sprites_redraw_other'),
    },
    sprites_delete: {
        zero: translate => translate('Delete ${0} pictures of ${1}?', 'scoped.count.sprites_delete_zero'),
        one: translate => translate('Delete ${0} picture of ${1}?', 'scoped.count.sprites_delete_one'),
        two: translate => translate('Delete ${0} pictures of ${1}?', 'scoped.count.sprites_delete_two'),
        few: translate => translate('Delete ${0} pictures of ${1}?', 'scoped.count.sprites_delete_few'),
        many: translate => translate('Delete ${0} pictures of ${1}?', 'scoped.count.sprites_delete_many'),
        other: translate => translate('Delete ${0} pictures of ${1}?', 'scoped.count.sprites_delete_other'),
    },
    litterbox_days: {
        zero: translate => translate('${0} days', 'scoped.count.litterbox_days_zero'),
        one: translate => translate('${0} day', 'scoped.count.litterbox_days_one'),
        two: translate => translate('${0} days', 'scoped.count.litterbox_days_two'),
        few: translate => translate('${0} days', 'scoped.count.litterbox_days_few'),
        many: translate => translate('${0} days', 'scoped.count.litterbox_days_many'),
        other: translate => translate('${0} days', 'scoped.count.litterbox_days_other'),
    },
    litterbox_deleted_ago: {
        zero: translate => translate('deleted ${0} days ago', 'scoped.count.litterbox_deleted_ago_zero'),
        one: translate => translate('deleted ${0} day ago', 'scoped.count.litterbox_deleted_ago_one'),
        two: translate => translate('deleted ${0} days ago', 'scoped.count.litterbox_deleted_ago_two'),
        few: translate => translate('deleted ${0} days ago', 'scoped.count.litterbox_deleted_ago_few'),
        many: translate => translate('deleted ${0} days ago', 'scoped.count.litterbox_deleted_ago_many'),
        other: translate => translate('deleted ${0} days ago', 'scoped.count.litterbox_deleted_ago_other'),
    },
    litterbox_days_left: {
        zero: translate => translate('${0} days left', 'scoped.count.litterbox_days_left_zero'),
        one: translate => translate('${0} day left', 'scoped.count.litterbox_days_left_one'),
        two: translate => translate('${0} days left', 'scoped.count.litterbox_days_left_two'),
        few: translate => translate('${0} days left', 'scoped.count.litterbox_days_left_few'),
        many: translate => translate('${0} days left', 'scoped.count.litterbox_days_left_many'),
        other: translate => translate('${0} days left', 'scoped.count.litterbox_days_left_other'),
    },
    litterbox_chats: {
        zero: translate => translate('${0} chats', 'scoped.count.litterbox_chats_zero'),
        one: translate => translate('${0} chat', 'scoped.count.litterbox_chats_one'),
        two: translate => translate('${0} chats', 'scoped.count.litterbox_chats_two'),
        few: translate => translate('${0} chats', 'scoped.count.litterbox_chats_few'),
        many: translate => translate('${0} chats', 'scoped.count.litterbox_chats_many'),
        other: translate => translate('${0} chats', 'scoped.count.litterbox_chats_other'),
    },
    litterbox_messages: {
        zero: translate => translate('${0} messages', 'scoped.count.litterbox_messages_zero'),
        one: translate => translate('${0} message', 'scoped.count.litterbox_messages_one'),
        two: translate => translate('${0} messages', 'scoped.count.litterbox_messages_two'),
        few: translate => translate('${0} messages', 'scoped.count.litterbox_messages_few'),
        many: translate => translate('${0} messages', 'scoped.count.litterbox_messages_many'),
        other: translate => translate('${0} messages', 'scoped.count.litterbox_messages_other'),
    },
    litterbox_note_links: {
        zero: translate => translate('${0} links from your notes were not re-made.', 'scoped.count.litterbox_note_links_zero'),
        one: translate => translate('${0} link from your notes was not re-made.', 'scoped.count.litterbox_note_links_one'),
        two: translate => translate('${0} links from your notes were not re-made.', 'scoped.count.litterbox_note_links_two'),
        few: translate => translate('${0} links from your notes were not re-made.', 'scoped.count.litterbox_note_links_few'),
        many: translate => translate('${0} links from your notes were not re-made.', 'scoped.count.litterbox_note_links_many'),
        other: translate => translate('${0} links from your notes were not re-made.', 'scoped.count.litterbox_note_links_other'),
    },
    litterbox_reminders_dropped: {
        zero: translate => translate('${0} reminders were dropped because their time had passed.', 'scoped.count.litterbox_reminders_dropped_zero'),
        one: translate => translate('${0} reminder was dropped because its time had passed.', 'scoped.count.litterbox_reminders_dropped_one'),
        two: translate => translate('${0} reminders were dropped because their time had passed.', 'scoped.count.litterbox_reminders_dropped_two'),
        few: translate => translate('${0} reminders were dropped because their time had passed.', 'scoped.count.litterbox_reminders_dropped_few'),
        many: translate => translate('${0} reminders were dropped because their time had passed.', 'scoped.count.litterbox_reminders_dropped_many'),
        other: translate => translate('${0} reminders were dropped because their time had passed.', 'scoped.count.litterbox_reminders_dropped_other'),
    },
    litterbox_back_chats_tags: {
        zero: translate => translate('${1} is back, with ${0} chats and its tags.', 'scoped.count.litterbox_back_chats_tags_zero'),
        one: translate => translate('${1} is back, with ${0} chat and its tags.', 'scoped.count.litterbox_back_chats_tags_one'),
        two: translate => translate('${1} is back, with ${0} chats and its tags.', 'scoped.count.litterbox_back_chats_tags_two'),
        few: translate => translate('${1} is back, with ${0} chats and its tags.', 'scoped.count.litterbox_back_chats_tags_few'),
        many: translate => translate('${1} is back, with ${0} chats and its tags.', 'scoped.count.litterbox_back_chats_tags_many'),
        other: translate => translate('${1} is back, with ${0} chats and its tags.', 'scoped.count.litterbox_back_chats_tags_other'),
    },
    litterbox_back_chats: {
        zero: translate => translate('${1} is back, with ${0} chats.', 'scoped.count.litterbox_back_chats_zero'),
        one: translate => translate('${1} is back, with ${0} chat.', 'scoped.count.litterbox_back_chats_one'),
        two: translate => translate('${1} is back, with ${0} chats.', 'scoped.count.litterbox_back_chats_two'),
        few: translate => translate('${1} is back, with ${0} chats.', 'scoped.count.litterbox_back_chats_few'),
        many: translate => translate('${1} is back, with ${0} chats.', 'scoped.count.litterbox_back_chats_many'),
        other: translate => translate('${1} is back, with ${0} chats.', 'scoped.count.litterbox_back_chats_other'),
    },
    litterbox_ask_characters: {
        zero: translate => translate('Delete ${0} characters for good?', 'scoped.count.litterbox_ask_characters_zero'),
        one: translate => translate('Delete ${0} character for good?', 'scoped.count.litterbox_ask_characters_one'),
        two: translate => translate('Delete ${0} characters for good?', 'scoped.count.litterbox_ask_characters_two'),
        few: translate => translate('Delete ${0} characters for good?', 'scoped.count.litterbox_ask_characters_few'),
        many: translate => translate('Delete ${0} characters for good?', 'scoped.count.litterbox_ask_characters_many'),
        other: translate => translate('Delete ${0} characters for good?', 'scoped.count.litterbox_ask_characters_other'),
    },
    litterbox_gone_characters: {
        zero: translate => translate('${0} characters deleted for good.', 'scoped.count.litterbox_gone_characters_zero'),
        one: translate => translate('${0} character deleted for good.', 'scoped.count.litterbox_gone_characters_one'),
        two: translate => translate('${0} characters deleted for good.', 'scoped.count.litterbox_gone_characters_two'),
        few: translate => translate('${0} characters deleted for good.', 'scoped.count.litterbox_gone_characters_few'),
        many: translate => translate('${0} characters deleted for good.', 'scoped.count.litterbox_gone_characters_many'),
        other: translate => translate('${0} characters deleted for good.', 'scoped.count.litterbox_gone_characters_other'),
    },
    litterbox_ask_groups: {
        zero: translate => translate('Delete ${0} groups for good?', 'scoped.count.litterbox_ask_groups_zero'),
        one: translate => translate('Delete ${0} group for good?', 'scoped.count.litterbox_ask_groups_one'),
        two: translate => translate('Delete ${0} groups for good?', 'scoped.count.litterbox_ask_groups_two'),
        few: translate => translate('Delete ${0} groups for good?', 'scoped.count.litterbox_ask_groups_few'),
        many: translate => translate('Delete ${0} groups for good?', 'scoped.count.litterbox_ask_groups_many'),
        other: translate => translate('Delete ${0} groups for good?', 'scoped.count.litterbox_ask_groups_other'),
    },
    litterbox_gone_groups: {
        zero: translate => translate('${0} groups deleted for good.', 'scoped.count.litterbox_gone_groups_zero'),
        one: translate => translate('${0} group deleted for good.', 'scoped.count.litterbox_gone_groups_one'),
        two: translate => translate('${0} groups deleted for good.', 'scoped.count.litterbox_gone_groups_two'),
        few: translate => translate('${0} groups deleted for good.', 'scoped.count.litterbox_gone_groups_few'),
        many: translate => translate('${0} groups deleted for good.', 'scoped.count.litterbox_gone_groups_many'),
        other: translate => translate('${0} groups deleted for good.', 'scoped.count.litterbox_gone_groups_other'),
    },
    litterbox_ask_chats: {
        zero: translate => translate('Delete ${0} chats for good?', 'scoped.count.litterbox_ask_chats_zero'),
        one: translate => translate('Delete ${0} chat for good?', 'scoped.count.litterbox_ask_chats_one'),
        two: translate => translate('Delete ${0} chats for good?', 'scoped.count.litterbox_ask_chats_two'),
        few: translate => translate('Delete ${0} chats for good?', 'scoped.count.litterbox_ask_chats_few'),
        many: translate => translate('Delete ${0} chats for good?', 'scoped.count.litterbox_ask_chats_many'),
        other: translate => translate('Delete ${0} chats for good?', 'scoped.count.litterbox_ask_chats_other'),
    },
    litterbox_gone_chats: {
        zero: translate => translate('${0} chats deleted for good.', 'scoped.count.litterbox_gone_chats_zero'),
        one: translate => translate('${0} chat deleted for good.', 'scoped.count.litterbox_gone_chats_one'),
        two: translate => translate('${0} chats deleted for good.', 'scoped.count.litterbox_gone_chats_two'),
        few: translate => translate('${0} chats deleted for good.', 'scoped.count.litterbox_gone_chats_few'),
        many: translate => translate('${0} chats deleted for good.', 'scoped.count.litterbox_gone_chats_many'),
        other: translate => translate('${0} chats deleted for good.', 'scoped.count.litterbox_gone_chats_other'),
    },
    litterbox_ask_presets: {
        zero: translate => translate('Delete ${0} presets for good?', 'scoped.count.litterbox_ask_presets_zero'),
        one: translate => translate('Delete ${0} preset for good?', 'scoped.count.litterbox_ask_presets_one'),
        two: translate => translate('Delete ${0} presets for good?', 'scoped.count.litterbox_ask_presets_two'),
        few: translate => translate('Delete ${0} presets for good?', 'scoped.count.litterbox_ask_presets_few'),
        many: translate => translate('Delete ${0} presets for good?', 'scoped.count.litterbox_ask_presets_many'),
        other: translate => translate('Delete ${0} presets for good?', 'scoped.count.litterbox_ask_presets_other'),
    },
    litterbox_gone_presets: {
        zero: translate => translate('${0} presets deleted for good.', 'scoped.count.litterbox_gone_presets_zero'),
        one: translate => translate('${0} preset deleted for good.', 'scoped.count.litterbox_gone_presets_one'),
        two: translate => translate('${0} presets deleted for good.', 'scoped.count.litterbox_gone_presets_two'),
        few: translate => translate('${0} presets deleted for good.', 'scoped.count.litterbox_gone_presets_few'),
        many: translate => translate('${0} presets deleted for good.', 'scoped.count.litterbox_gone_presets_many'),
        other: translate => translate('${0} presets deleted for good.', 'scoped.count.litterbox_gone_presets_other'),
    },
    litterbox_ask_backgrounds: {
        zero: translate => translate('Delete ${0} backgrounds for good?', 'scoped.count.litterbox_ask_backgrounds_zero'),
        one: translate => translate('Delete ${0} background for good?', 'scoped.count.litterbox_ask_backgrounds_one'),
        two: translate => translate('Delete ${0} backgrounds for good?', 'scoped.count.litterbox_ask_backgrounds_two'),
        few: translate => translate('Delete ${0} backgrounds for good?', 'scoped.count.litterbox_ask_backgrounds_few'),
        many: translate => translate('Delete ${0} backgrounds for good?', 'scoped.count.litterbox_ask_backgrounds_many'),
        other: translate => translate('Delete ${0} backgrounds for good?', 'scoped.count.litterbox_ask_backgrounds_other'),
    },
    litterbox_gone_backgrounds: {
        zero: translate => translate('${0} backgrounds deleted for good.', 'scoped.count.litterbox_gone_backgrounds_zero'),
        one: translate => translate('${0} background deleted for good.', 'scoped.count.litterbox_gone_backgrounds_one'),
        two: translate => translate('${0} backgrounds deleted for good.', 'scoped.count.litterbox_gone_backgrounds_two'),
        few: translate => translate('${0} backgrounds deleted for good.', 'scoped.count.litterbox_gone_backgrounds_few'),
        many: translate => translate('${0} backgrounds deleted for good.', 'scoped.count.litterbox_gone_backgrounds_many'),
        other: translate => translate('${0} backgrounds deleted for good.', 'scoped.count.litterbox_gone_backgrounds_other'),
    },
    litterbox_ask_agents: {
        zero: translate => translate('Delete ${0} Agents for good?', 'scoped.count.litterbox_ask_agents_zero'),
        one: translate => translate('Delete ${0} Agent for good?', 'scoped.count.litterbox_ask_agents_one'),
        two: translate => translate('Delete ${0} Agents for good?', 'scoped.count.litterbox_ask_agents_two'),
        few: translate => translate('Delete ${0} Agents for good?', 'scoped.count.litterbox_ask_agents_few'),
        many: translate => translate('Delete ${0} Agents for good?', 'scoped.count.litterbox_ask_agents_many'),
        other: translate => translate('Delete ${0} Agents for good?', 'scoped.count.litterbox_ask_agents_other'),
    },
    litterbox_gone_agents: {
        zero: translate => translate('${0} Agents deleted for good.', 'scoped.count.litterbox_gone_agents_zero'),
        one: translate => translate('${0} Agent deleted for good.', 'scoped.count.litterbox_gone_agents_one'),
        two: translate => translate('${0} Agents deleted for good.', 'scoped.count.litterbox_gone_agents_two'),
        few: translate => translate('${0} Agents deleted for good.', 'scoped.count.litterbox_gone_agents_few'),
        many: translate => translate('${0} Agents deleted for good.', 'scoped.count.litterbox_gone_agents_many'),
        other: translate => translate('${0} Agents deleted for good.', 'scoped.count.litterbox_gone_agents_other'),
    },
    litterbox_loss_chats: {
        zero: translate => translate('It removes the character, ${0} chats and its Time Machine versions.', 'scoped.count.litterbox_loss_chats_zero'),
        one: translate => translate('It removes the character, ${0} chat and its Time Machine versions.', 'scoped.count.litterbox_loss_chats_one'),
        two: translate => translate('It removes the character, ${0} chats and its Time Machine versions.', 'scoped.count.litterbox_loss_chats_two'),
        few: translate => translate('It removes the character, ${0} chats and its Time Machine versions.', 'scoped.count.litterbox_loss_chats_few'),
        many: translate => translate('It removes the character, ${0} chats and its Time Machine versions.', 'scoped.count.litterbox_loss_chats_many'),
        other: translate => translate('It removes the character, ${0} chats and its Time Machine versions.', 'scoped.count.litterbox_loss_chats_other'),
    },
    litterbox_keep_one: {
        zero: translate => translate('You can restore it from the Litterbox for ${0} days.', 'scoped.count.litterbox_keep_one_zero'),
        one: translate => translate('You can restore it from the Litterbox for ${0} day.', 'scoped.count.litterbox_keep_one_one'),
        two: translate => translate('You can restore it from the Litterbox for ${0} days.', 'scoped.count.litterbox_keep_one_two'),
        few: translate => translate('You can restore it from the Litterbox for ${0} days.', 'scoped.count.litterbox_keep_one_few'),
        many: translate => translate('You can restore it from the Litterbox for ${0} days.', 'scoped.count.litterbox_keep_one_many'),
        other: translate => translate('You can restore it from the Litterbox for ${0} days.', 'scoped.count.litterbox_keep_one_other'),
    },
    litterbox_keep_many: {
        zero: translate => translate('You can restore them from the Litterbox for ${0} days.', 'scoped.count.litterbox_keep_many_zero'),
        one: translate => translate('You can restore them from the Litterbox for ${0} day.', 'scoped.count.litterbox_keep_many_one'),
        two: translate => translate('You can restore them from the Litterbox for ${0} days.', 'scoped.count.litterbox_keep_many_two'),
        few: translate => translate('You can restore them from the Litterbox for ${0} days.', 'scoped.count.litterbox_keep_many_few'),
        many: translate => translate('You can restore them from the Litterbox for ${0} days.', 'scoped.count.litterbox_keep_many_many'),
        other: translate => translate('You can restore them from the Litterbox for ${0} days.', 'scoped.count.litterbox_keep_many_other'),
    },
    litterbox_older: {
        zero: translate => translate('${0} items are older than ${1}. They will be deleted for good tomorrow.', 'scoped.count.litterbox_older_zero'),
        one: translate => translate('${0} item is older than ${1}. It will be deleted for good tomorrow.', 'scoped.count.litterbox_older_one'),
        two: translate => translate('${0} items are older than ${1}. They will be deleted for good tomorrow.', 'scoped.count.litterbox_older_two'),
        few: translate => translate('${0} items are older than ${1}. They will be deleted for good tomorrow.', 'scoped.count.litterbox_older_few'),
        many: translate => translate('${0} items are older than ${1}. They will be deleted for good tomorrow.', 'scoped.count.litterbox_older_many'),
        other: translate => translate('${0} items are older than ${1}. They will be deleted for good tomorrow.', 'scoped.count.litterbox_older_other'),
    },
    litterbox_together: {
        zero: translate => translate('Deleted together: ${0} items', 'scoped.count.litterbox_together_zero'),
        one: translate => translate('Deleted together: ${0} item', 'scoped.count.litterbox_together_one'),
        two: translate => translate('Deleted together: ${0} items', 'scoped.count.litterbox_together_two'),
        few: translate => translate('Deleted together: ${0} items', 'scoped.count.litterbox_together_few'),
        many: translate => translate('Deleted together: ${0} items', 'scoped.count.litterbox_together_many'),
        other: translate => translate('Deleted together: ${0} items', 'scoped.count.litterbox_together_other'),
    },
    litterbox_restored: {
        zero: translate => translate('${0} items restored.', 'scoped.count.litterbox_restored_zero'),
        one: translate => translate('${0} item restored.', 'scoped.count.litterbox_restored_one'),
        two: translate => translate('${0} items restored.', 'scoped.count.litterbox_restored_two'),
        few: translate => translate('${0} items restored.', 'scoped.count.litterbox_restored_few'),
        many: translate => translate('${0} items restored.', 'scoped.count.litterbox_restored_many'),
        other: translate => translate('${0} items restored.', 'scoped.count.litterbox_restored_other'),
    },
    litterbox_empty: {
        zero: translate => translate('${0} items (${1}) will be deleted for good. This cannot be undone.', 'scoped.count.litterbox_empty_zero'),
        one: translate => translate('${0} item (${1}) will be deleted for good. This cannot be undone.', 'scoped.count.litterbox_empty_one'),
        two: translate => translate('${0} items (${1}) will be deleted for good. This cannot be undone.', 'scoped.count.litterbox_empty_two'),
        few: translate => translate('${0} items (${1}) will be deleted for good. This cannot be undone.', 'scoped.count.litterbox_empty_few'),
        many: translate => translate('${0} items (${1}) will be deleted for good. This cannot be undone.', 'scoped.count.litterbox_empty_many'),
        other: translate => translate('${0} items (${1}) will be deleted for good. This cannot be undone.', 'scoped.count.litterbox_empty_other'),
    },
    litterbox_not_deleted: {
        zero: translate => translate('${0} items could not be deleted. Try again.', 'scoped.count.litterbox_not_deleted_zero'),
        one: translate => translate('${0} item could not be deleted. Try again.', 'scoped.count.litterbox_not_deleted_one'),
        two: translate => translate('${0} items could not be deleted. Try again.', 'scoped.count.litterbox_not_deleted_two'),
        few: translate => translate('${0} items could not be deleted. Try again.', 'scoped.count.litterbox_not_deleted_few'),
        many: translate => translate('${0} items could not be deleted. Try again.', 'scoped.count.litterbox_not_deleted_many'),
        other: translate => translate('${0} items could not be deleted. Try again.', 'scoped.count.litterbox_not_deleted_other'),
    },
    litterbox_moved: {
        zero: translate => translate('${0} items moved to the Litterbox.', 'scoped.count.litterbox_moved_zero'),
        one: translate => translate('${0} item moved to the Litterbox.', 'scoped.count.litterbox_moved_one'),
        two: translate => translate('${0} items moved to the Litterbox.', 'scoped.count.litterbox_moved_two'),
        few: translate => translate('${0} items moved to the Litterbox.', 'scoped.count.litterbox_moved_few'),
        many: translate => translate('${0} items moved to the Litterbox.', 'scoped.count.litterbox_moved_many'),
        other: translate => translate('${0} items moved to the Litterbox.', 'scoped.count.litterbox_moved_other'),
    },
    litterbox_move_backgrounds: {
        zero: translate => translate('Move ${0} backgrounds to the Litterbox?', 'scoped.count.litterbox_move_backgrounds_zero'),
        one: translate => translate('Move ${0} background to the Litterbox?', 'scoped.count.litterbox_move_backgrounds_one'),
        two: translate => translate('Move ${0} backgrounds to the Litterbox?', 'scoped.count.litterbox_move_backgrounds_two'),
        few: translate => translate('Move ${0} backgrounds to the Litterbox?', 'scoped.count.litterbox_move_backgrounds_few'),
        many: translate => translate('Move ${0} backgrounds to the Litterbox?', 'scoped.count.litterbox_move_backgrounds_many'),
        other: translate => translate('Move ${0} backgrounds to the Litterbox?', 'scoped.count.litterbox_move_backgrounds_other'),
    },
    litterbox_move_groups: {
        zero: translate => translate('Move ${0} groups to the Litterbox?', 'scoped.count.litterbox_move_groups_zero'),
        one: translate => translate('Move ${0} group to the Litterbox?', 'scoped.count.litterbox_move_groups_one'),
        two: translate => translate('Move ${0} groups to the Litterbox?', 'scoped.count.litterbox_move_groups_two'),
        few: translate => translate('Move ${0} groups to the Litterbox?', 'scoped.count.litterbox_move_groups_few'),
        many: translate => translate('Move ${0} groups to the Litterbox?', 'scoped.count.litterbox_move_groups_many'),
        other: translate => translate('Move ${0} groups to the Litterbox?', 'scoped.count.litterbox_move_groups_other'),
    },
    litterbox_move_characters: {
        zero: translate => translate('Move ${0} characters to the Litterbox?', 'scoped.count.litterbox_move_characters_zero'),
        one: translate => translate('Move ${0} character to the Litterbox?', 'scoped.count.litterbox_move_characters_one'),
        two: translate => translate('Move ${0} characters to the Litterbox?', 'scoped.count.litterbox_move_characters_two'),
        few: translate => translate('Move ${0} characters to the Litterbox?', 'scoped.count.litterbox_move_characters_few'),
        many: translate => translate('Move ${0} characters to the Litterbox?', 'scoped.count.litterbox_move_characters_many'),
        other: translate => translate('Move ${0} characters to the Litterbox?', 'scoped.count.litterbox_move_characters_other'),
    },
    litterbox_move_agents: {
        zero: translate => translate('Move ${0} Agents to the Litterbox?', 'scoped.count.litterbox_move_agents_zero'),
        one: translate => translate('Move ${0} Agent to the Litterbox?', 'scoped.count.litterbox_move_agents_one'),
        two: translate => translate('Move ${0} Agents to the Litterbox?', 'scoped.count.litterbox_move_agents_two'),
        few: translate => translate('Move ${0} Agents to the Litterbox?', 'scoped.count.litterbox_move_agents_few'),
        many: translate => translate('Move ${0} Agents to the Litterbox?', 'scoped.count.litterbox_move_agents_many'),
        other: translate => translate('Move ${0} Agents to the Litterbox?', 'scoped.count.litterbox_move_agents_other'),
    },
    litterbox_move_chats: {
        zero: translate => translate('Move ${0} chats to the Litterbox?', 'scoped.count.litterbox_move_chats_zero'),
        one: translate => translate('Move ${0} chat to the Litterbox?', 'scoped.count.litterbox_move_chats_one'),
        two: translate => translate('Move ${0} chats to the Litterbox?', 'scoped.count.litterbox_move_chats_two'),
        few: translate => translate('Move ${0} chats to the Litterbox?', 'scoped.count.litterbox_move_chats_few'),
        many: translate => translate('Move ${0} chats to the Litterbox?', 'scoped.count.litterbox_move_chats_many'),
        other: translate => translate('Move ${0} chats to the Litterbox?', 'scoped.count.litterbox_move_chats_other'),
    },
    litterbox_move_presets: {
        zero: translate => translate('Move ${0} selected presets to the Litterbox?', 'scoped.count.litterbox_move_presets_zero'),
        one: translate => translate('Move ${0} selected preset to the Litterbox?', 'scoped.count.litterbox_move_presets_one'),
        two: translate => translate('Move ${0} selected presets to the Litterbox?', 'scoped.count.litterbox_move_presets_two'),
        few: translate => translate('Move ${0} selected presets to the Litterbox?', 'scoped.count.litterbox_move_presets_few'),
        many: translate => translate('Move ${0} selected presets to the Litterbox?', 'scoped.count.litterbox_move_presets_many'),
        other: translate => translate('Move ${0} selected presets to the Litterbox?', 'scoped.count.litterbox_move_presets_other'),
    },
    litterbox_move_templates: {
        zero: translate => translate('Move ${0} selected templates to the Litterbox?', 'scoped.count.litterbox_move_templates_zero'),
        one: translate => translate('Move ${0} selected template to the Litterbox?', 'scoped.count.litterbox_move_templates_one'),
        two: translate => translate('Move ${0} selected templates to the Litterbox?', 'scoped.count.litterbox_move_templates_two'),
        few: translate => translate('Move ${0} selected templates to the Litterbox?', 'scoped.count.litterbox_move_templates_few'),
        many: translate => translate('Move ${0} selected templates to the Litterbox?', 'scoped.count.litterbox_move_templates_many'),
        other: translate => translate('Move ${0} selected templates to the Litterbox?', 'scoped.count.litterbox_move_templates_other'),
    },
    sandbox_images: {
        zero: translate => translate('${1} images', 'scoped.count.sandbox_images_zero'),
        one: translate => translate('${1} image', 'scoped.count.sandbox_images_one'),
        two: translate => translate('${1} images', 'scoped.count.sandbox_images_two'),
        few: translate => translate('${1} images', 'scoped.count.sandbox_images_few'),
        many: translate => translate('${1} images', 'scoped.count.sandbox_images_many'),
        other: translate => translate('${1} images', 'scoped.count.sandbox_images_other'),
    },
    sandbox_prompts_added: {
        zero: translate => translate('${0} prompts added to the queue.', 'scoped.count.sandbox_prompts_added_zero'),
        one: translate => translate('${0} prompt added to the queue.', 'scoped.count.sandbox_prompts_added_one'),
        two: translate => translate('${0} prompts added to the queue.', 'scoped.count.sandbox_prompts_added_two'),
        few: translate => translate('${0} prompts added to the queue.', 'scoped.count.sandbox_prompts_added_few'),
        many: translate => translate('${0} prompts added to the queue.', 'scoped.count.sandbox_prompts_added_many'),
        other: translate => translate('${0} prompts added to the queue.', 'scoped.count.sandbox_prompts_added_other'),
    },
    sandbox_add_prompts: {
        zero: translate => translate('Add ${0} prompts to the queue? Your image service may charge for each picture.', 'scoped.count.sandbox_add_prompts_zero'),
        one: translate => translate('Add ${0} prompt to the queue? Your image service may charge for each picture.', 'scoped.count.sandbox_add_prompts_one'),
        two: translate => translate('Add ${0} prompts to the queue? Your image service may charge for each picture.', 'scoped.count.sandbox_add_prompts_two'),
        few: translate => translate('Add ${0} prompts to the queue? Your image service may charge for each picture.', 'scoped.count.sandbox_add_prompts_few'),
        many: translate => translate('Add ${0} prompts to the queue? Your image service may charge for each picture.', 'scoped.count.sandbox_add_prompts_many'),
        other: translate => translate('Add ${0} prompts to the queue? Your image service may charge for each picture.', 'scoped.count.sandbox_add_prompts_other'),
    },
    sandbox_draw_images: {
        zero: translate => translate('Draw ${0} images? Your image service may charge for each one.', 'scoped.count.sandbox_draw_images_zero'),
        one: translate => translate('Draw ${0} image? Your image service may charge for each one.', 'scoped.count.sandbox_draw_images_one'),
        two: translate => translate('Draw ${0} images? Your image service may charge for each one.', 'scoped.count.sandbox_draw_images_two'),
        few: translate => translate('Draw ${0} images? Your image service may charge for each one.', 'scoped.count.sandbox_draw_images_few'),
        many: translate => translate('Draw ${0} images? Your image service may charge for each one.', 'scoped.count.sandbox_draw_images_many'),
        other: translate => translate('Draw ${0} images? Your image service may charge for each one.', 'scoped.count.sandbox_draw_images_other'),
    },
    sandbox_no_room: {
        zero: translate => translate('${0} images did not fit. The Sandbox holds 16 at most.', 'scoped.count.sandbox_no_room_zero'),
        one: translate => translate('${0} image did not fit. The Sandbox holds 16 at most.', 'scoped.count.sandbox_no_room_one'),
        two: translate => translate('${0} images did not fit. The Sandbox holds 16 at most.', 'scoped.count.sandbox_no_room_two'),
        few: translate => translate('${0} images did not fit. The Sandbox holds 16 at most.', 'scoped.count.sandbox_no_room_few'),
        many: translate => translate('${0} images did not fit. The Sandbox holds 16 at most.', 'scoped.count.sandbox_no_room_many'),
        other: translate => translate('${0} images did not fit. The Sandbox holds 16 at most.', 'scoped.count.sandbox_no_room_other'),
    },
    sandbox_too_many: {
        zero: translate => translate('That makes ${0} images. One run can draw ${1} at most.', 'scoped.count.sandbox_too_many_zero'),
        one: translate => translate('That makes ${0} image. One run can draw ${1} at most.', 'scoped.count.sandbox_too_many_one'),
        two: translate => translate('That makes ${0} images. One run can draw ${1} at most.', 'scoped.count.sandbox_too_many_two'),
        few: translate => translate('That makes ${0} images. One run can draw ${1} at most.', 'scoped.count.sandbox_too_many_few'),
        many: translate => translate('That makes ${0} images. One run can draw ${1} at most.', 'scoped.count.sandbox_too_many_many'),
        other: translate => translate('That makes ${0} images. One run can draw ${1} at most.', 'scoped.count.sandbox_too_many_other'),
    },
    ica_lines: {
        zero: translate => translate('${0} lines', 'scoped.count.ica_lines_zero'),
        one: translate => translate('${0} line', 'scoped.count.ica_lines_one'),
        two: translate => translate('${0} lines', 'scoped.count.ica_lines_two'),
        few: translate => translate('${0} lines', 'scoped.count.ica_lines_few'),
        many: translate => translate('${0} lines', 'scoped.count.ica_lines_many'),
        other: translate => translate('${0} lines', 'scoped.count.ica_lines_other'),
    },
    ica_regex: {
        zero: translate => translate('${0} regex', 'scoped.count.ica_regex_zero'),
        one: translate => translate('${0} regex', 'scoped.count.ica_regex_one'),
        two: translate => translate('${0} regex', 'scoped.count.ica_regex_two'),
        few: translate => translate('${0} regex', 'scoped.count.ica_regex_few'),
        many: translate => translate('${0} regex', 'scoped.count.ica_regex_many'),
        other: translate => translate('${0} regex', 'scoped.count.ica_regex_other'),
    },
    ica_ships_regex: {
        zero: translate => translate('This template ships with ${0} regex.', 'scoped.count.ica_ships_regex_zero'),
        one: translate => translate('This template ships with ${0} regex.', 'scoped.count.ica_ships_regex_one'),
        two: translate => translate('This template ships with ${0} regex.', 'scoped.count.ica_ships_regex_two'),
        few: translate => translate('This template ships with ${0} regex.', 'scoped.count.ica_ships_regex_few'),
        many: translate => translate('This template ships with ${0} regex.', 'scoped.count.ica_ships_regex_many'),
        other: translate => translate('This template ships with ${0} regex.', 'scoped.count.ica_ships_regex_other'),
    },
    ica_styles: {
        zero: translate => translate('${0} styles', 'scoped.count.ica_styles_zero'),
        one: translate => translate('${0} style', 'scoped.count.ica_styles_one'),
        two: translate => translate('${0} styles', 'scoped.count.ica_styles_two'),
        few: translate => translate('${0} styles', 'scoped.count.ica_styles_few'),
        many: translate => translate('${0} styles', 'scoped.count.ica_styles_many'),
        other: translate => translate('${0} styles', 'scoped.count.ica_styles_other'),
    },
    ica_customised: {
        zero: translate => translate('${0} customised', 'scoped.count.ica_customised_zero'),
        one: translate => translate('${0} customised', 'scoped.count.ica_customised_one'),
        two: translate => translate('${0} customised', 'scoped.count.ica_customised_two'),
        few: translate => translate('${0} customised', 'scoped.count.ica_customised_few'),
        many: translate => translate('${0} customised', 'scoped.count.ica_customised_many'),
        other: translate => translate('${0} customised', 'scoped.count.ica_customised_other'),
    },
    ica_selected_agents: {
        zero: translate => translate('${0} agents selected', 'scoped.count.ica_selected_agents_zero'),
        one: translate => translate('${0} agent selected', 'scoped.count.ica_selected_agents_one'),
        two: translate => translate('${0} agents selected', 'scoped.count.ica_selected_agents_two'),
        few: translate => translate('${0} agents selected', 'scoped.count.ica_selected_agents_few'),
        many: translate => translate('${0} agents selected', 'scoped.count.ica_selected_agents_many'),
        other: translate => translate('${0} agents selected', 'scoped.count.ica_selected_agents_other'),
    },
    ica_selected_companions: {
        zero: translate => translate('${0} companions', 'scoped.count.ica_selected_companions_zero'),
        one: translate => translate('${0} companion', 'scoped.count.ica_selected_companions_one'),
        two: translate => translate('${0} companions', 'scoped.count.ica_selected_companions_two'),
        few: translate => translate('${0} companions', 'scoped.count.ica_selected_companions_few'),
        many: translate => translate('${0} companions', 'scoped.count.ica_selected_companions_many'),
        other: translate => translate('${0} companions', 'scoped.count.ica_selected_companions_other'),
    },
    ica_selected_after_reply: {
        zero: translate => translate('${0} after-reply agents selected', 'scoped.count.ica_selected_after_reply_zero'),
        one: translate => translate('${0} after-reply agent selected', 'scoped.count.ica_selected_after_reply_one'),
        two: translate => translate('${0} after-reply agents selected', 'scoped.count.ica_selected_after_reply_two'),
        few: translate => translate('${0} after-reply agents selected', 'scoped.count.ica_selected_after_reply_few'),
        many: translate => translate('${0} after-reply agents selected', 'scoped.count.ica_selected_after_reply_many'),
        other: translate => translate('${0} after-reply agents selected', 'scoped.count.ica_selected_after_reply_other'),
    },
    ica_now_together: {
        zero: translate => translate('${0} companions now run in one request.', 'scoped.count.ica_now_together_zero'),
        one: translate => translate('${0} companion now runs in one request.', 'scoped.count.ica_now_together_one'),
        two: translate => translate('${0} companions now run in one request.', 'scoped.count.ica_now_together_two'),
        few: translate => translate('${0} companions now run in one request.', 'scoped.count.ica_now_together_few'),
        many: translate => translate('${0} companions now run in one request.', 'scoped.count.ica_now_together_many'),
        other: translate => translate('${0} companions now run in one request.', 'scoped.count.ica_now_together_other'),
    },
    ica_now_apart: {
        zero: translate => translate('${0} companions now run in their own requests.', 'scoped.count.ica_now_apart_zero'),
        one: translate => translate('${0} companion now runs in its own request.', 'scoped.count.ica_now_apart_one'),
        two: translate => translate('${0} companions now run in their own requests.', 'scoped.count.ica_now_apart_two'),
        few: translate => translate('${0} companions now run in their own requests.', 'scoped.count.ica_now_apart_few'),
        many: translate => translate('${0} companions now run in their own requests.', 'scoped.count.ica_now_apart_many'),
        other: translate => translate('${0} companions now run in their own requests.', 'scoped.count.ica_now_apart_other'),
    },
    pathfinder_injected: {
        zero: translate => translate('Injected context: ${0} characters', 'scoped.count.pathfinder_injected_zero'),
        one: translate => translate('Injected context: ${0} character', 'scoped.count.pathfinder_injected_one'),
        two: translate => translate('Injected context: ${0} characters', 'scoped.count.pathfinder_injected_two'),
        few: translate => translate('Injected context: ${0} characters', 'scoped.count.pathfinder_injected_few'),
        many: translate => translate('Injected context: ${0} characters', 'scoped.count.pathfinder_injected_many'),
        other: translate => translate('Injected context: ${0} characters', 'scoped.count.pathfinder_injected_other'),
    },
    pathfinder_started: {
        zero: translate => translate('Started “${1}” at ${2} (${0} stages).', 'scoped.count.pathfinder_started_zero'),
        one: translate => translate('Started “${1}” at ${2} (${0} stage).', 'scoped.count.pathfinder_started_one'),
        two: translate => translate('Started “${1}” at ${2} (${0} stages).', 'scoped.count.pathfinder_started_two'),
        few: translate => translate('Started “${1}” at ${2} (${0} stages).', 'scoped.count.pathfinder_started_few'),
        many: translate => translate('Started “${1}” at ${2} (${0} stages).', 'scoped.count.pathfinder_started_many'),
        other: translate => translate('Started “${1}” at ${2} (${0} stages).', 'scoped.count.pathfinder_started_other'),
    },
    expression_sprites: {
        zero: translate => translate('${0} sprites', 'scoped.count.expression_sprites_zero'),
        one: translate => translate('${0} sprite', 'scoped.count.expression_sprites_one'),
        two: translate => translate('${0} sprites', 'scoped.count.expression_sprites_two'),
        few: translate => translate('${0} sprites', 'scoped.count.expression_sprites_few'),
        many: translate => translate('${0} sprites', 'scoped.count.expression_sprites_many'),
        other: translate => translate('${0} sprites', 'scoped.count.expression_sprites_other'),
    },
    expression_copied_library: {
        zero: translate => translate('Copied ${0} pictures to your Boxes & Kitties Library.', 'scoped.count.expression_copied_library_zero'),
        one: translate => translate('Copied ${0} picture to your Boxes & Kitties Library.', 'scoped.count.expression_copied_library_one'),
        two: translate => translate('Copied ${0} pictures to your Boxes & Kitties Library.', 'scoped.count.expression_copied_library_two'),
        few: translate => translate('Copied ${0} pictures to your Boxes & Kitties Library.', 'scoped.count.expression_copied_library_few'),
        many: translate => translate('Copied ${0} pictures to your Boxes & Kitties Library.', 'scoped.count.expression_copied_library_many'),
        other: translate => translate('Copied ${0} pictures to your Boxes & Kitties Library.', 'scoped.count.expression_copied_library_other'),
    },
    expression_copied_page: {
        zero: translate => translate('Copied ${0} pictures to Character Expressions.', 'scoped.count.expression_copied_page_zero'),
        one: translate => translate('Copied ${0} picture to Character Expressions.', 'scoped.count.expression_copied_page_one'),
        two: translate => translate('Copied ${0} pictures to Character Expressions.', 'scoped.count.expression_copied_page_two'),
        few: translate => translate('Copied ${0} pictures to Character Expressions.', 'scoped.count.expression_copied_page_few'),
        many: translate => translate('Copied ${0} pictures to Character Expressions.', 'scoped.count.expression_copied_page_many'),
        other: translate => translate('Copied ${0} pictures to Character Expressions.', 'scoped.count.expression_copied_page_other'),
    },
    bulk_tags_characters: {
        zero: translate => translate('Modify tags of ${0} characters', 'scoped.count.bulk_tags_characters_zero'),
        one: translate => translate('Modify tags of ${0} character', 'scoped.count.bulk_tags_characters_one'),
        two: translate => translate('Modify tags of ${0} characters', 'scoped.count.bulk_tags_characters_two'),
        few: translate => translate('Modify tags of ${0} characters', 'scoped.count.bulk_tags_characters_few'),
        many: translate => translate('Modify tags of ${0} characters', 'scoped.count.bulk_tags_characters_many'),
        other: translate => translate('Modify tags of ${0} characters', 'scoped.count.bulk_tags_characters_other'),
    },
    bulk_tags_groups: {
        zero: translate => translate('Modify tags of ${0} groups', 'scoped.count.bulk_tags_groups_zero'),
        one: translate => translate('Modify tags of ${0} group', 'scoped.count.bulk_tags_groups_one'),
        two: translate => translate('Modify tags of ${0} groups', 'scoped.count.bulk_tags_groups_two'),
        few: translate => translate('Modify tags of ${0} groups', 'scoped.count.bulk_tags_groups_few'),
        many: translate => translate('Modify tags of ${0} groups', 'scoped.count.bulk_tags_groups_many'),
        other: translate => translate('Modify tags of ${0} groups', 'scoped.count.bulk_tags_groups_other'),
    },
    bulk_delete_characters: {
        zero: translate => translate('Delete ${0} characters?', 'scoped.count.bulk_delete_characters_zero'),
        one: translate => translate('Delete ${0} character?', 'scoped.count.bulk_delete_characters_one'),
        two: translate => translate('Delete ${0} characters?', 'scoped.count.bulk_delete_characters_two'),
        few: translate => translate('Delete ${0} characters?', 'scoped.count.bulk_delete_characters_few'),
        many: translate => translate('Delete ${0} characters?', 'scoped.count.bulk_delete_characters_many'),
        other: translate => translate('Delete ${0} characters?', 'scoped.count.bulk_delete_characters_other'),
    },
    bulk_delete_groups: {
        zero: translate => translate('Delete ${0} groups?', 'scoped.count.bulk_delete_groups_zero'),
        one: translate => translate('Delete ${0} group?', 'scoped.count.bulk_delete_groups_one'),
        two: translate => translate('Delete ${0} groups?', 'scoped.count.bulk_delete_groups_two'),
        few: translate => translate('Delete ${0} groups?', 'scoped.count.bulk_delete_groups_few'),
        many: translate => translate('Delete ${0} groups?', 'scoped.count.bulk_delete_groups_many'),
        other: translate => translate('Delete ${0} groups?', 'scoped.count.bulk_delete_groups_other'),
    },
    conversation_pals: {
        zero: translate => translate('${0} pals can chime in', 'scoped.count.conversation_pals_zero'),
        one: translate => translate('${0} pal can chime in', 'scoped.count.conversation_pals_one'),
        two: translate => translate('${0} pals can chime in', 'scoped.count.conversation_pals_two'),
        few: translate => translate('${0} pals can chime in', 'scoped.count.conversation_pals_few'),
        many: translate => translate('${0} pals can chime in', 'scoped.count.conversation_pals_many'),
        other: translate => translate('${0} pals can chime in', 'scoped.count.conversation_pals_other'),
    },
    conversation_pals_sentence: {
        zero: translate => translate('${0} pals can chime in.', 'scoped.count.conversation_pals_sentence_zero'),
        one: translate => translate('${0} pal can chime in.', 'scoped.count.conversation_pals_sentence_one'),
        two: translate => translate('${0} pals can chime in.', 'scoped.count.conversation_pals_sentence_two'),
        few: translate => translate('${0} pals can chime in.', 'scoped.count.conversation_pals_sentence_few'),
        many: translate => translate('${0} pals can chime in.', 'scoped.count.conversation_pals_sentence_many'),
        other: translate => translate('${0} pals can chime in.', 'scoped.count.conversation_pals_sentence_other'),
    },
    ica_notes: {
        zero: translate => translate('${0} notes', 'scoped.count.ica_notes_zero'),
        one: translate => translate('${0} note', 'scoped.count.ica_notes_one'),
        two: translate => translate('${0} notes', 'scoped.count.ica_notes_two'),
        few: translate => translate('${0} notes', 'scoped.count.ica_notes_few'),
        many: translate => translate('${0} notes', 'scoped.count.ica_notes_many'),
        other: translate => translate('${0} notes', 'scoped.count.ica_notes_other'),
    },
    ica_messages: {
        zero: translate => translate('${0} messages', 'scoped.count.ica_messages_zero'),
        one: translate => translate('${0} message', 'scoped.count.ica_messages_one'),
        two: translate => translate('${0} messages', 'scoped.count.ica_messages_two'),
        few: translate => translate('${0} messages', 'scoped.count.ica_messages_few'),
        many: translate => translate('${0} messages', 'scoped.count.ica_messages_many'),
        other: translate => translate('${0} messages', 'scoped.count.ica_messages_other'),
    },
    ica_companions: {
        zero: translate => translate('${0} companions', 'scoped.count.ica_companions_zero'),
        one: translate => translate('${0} companion', 'scoped.count.ica_companions_one'),
        two: translate => translate('${0} companions', 'scoped.count.ica_companions_two'),
        few: translate => translate('${0} companions', 'scoped.count.ica_companions_few'),
        many: translate => translate('${0} companions', 'scoped.count.ica_companions_many'),
        other: translate => translate('${0} companions', 'scoped.count.ica_companions_other'),
    },
    ica_put_back_notes: {
        zero: translate => translate('Put back ${0} notes.', 'scoped.count.ica_put_back_notes_zero'),
        one: translate => translate('Put back ${0} note.', 'scoped.count.ica_put_back_notes_one'),
        two: translate => translate('Put back ${0} notes.', 'scoped.count.ica_put_back_notes_two'),
        few: translate => translate('Put back ${0} notes.', 'scoped.count.ica_put_back_notes_few'),
        many: translate => translate('Put back ${0} notes.', 'scoped.count.ica_put_back_notes_many'),
        other: translate => translate('Put back ${0} notes.', 'scoped.count.ica_put_back_notes_other'),
    },
};

// These Turkish count frames predate scoped keys. Each supplied noun or adjective
// already follows every numeral unchanged. No other locale inherits these short keys.
const turkishCountFrames = {
    purrk_resting: 'Resting for ${0} turn(s)',
    commands: '${0} commands', tags: '${0} tags', folders: '${0} folders', matches: '${0} matches',
    tags_selected: '${0} selected', characters_selected: '${0} selected', swipes: '${0} swipes', tokens: '${0} tokens',
};

// The other shipped bulk-update success frames refer to multiple agents, owners or templates.
export function agentUpdateSuccessFallbackKey(count, locale) {
    const language = languageOf(locale);
    if (language === 'en') return;
    if (count === 1 && !['ja', 'ko', 'th', 'zh'].includes(language)) return;
    return 'Updated ${0} agent(s) to their latest templates.';
}

// These previously shipped Turkish frames keep the same meaning in this specific UI.
function legacyCountKey(sense, count, language, forms) {
    if (language === 'en') return;
    if (sense === 'ica_update_all_title') return 'Update ${0} agent(s) that have a newer version';
    if (language !== 'tr') return;
    if (turkishCountFrames[sense]) return turkishCountFrames[sense];
    const english = text => text;
    switch (sense) {
        case 'scene_director_timeout':
        case 'scene_director_last_timeout':
        case 'scratchpad_unsaved_changes':
        case 'scratchpad_notes':
        case 'scratchpad_other_matches':
        case 'miso_apply_settings':
        case 'miso_applying_settings':
        case 'miso_restoring_settings':
            return count === 1 ? forms.one(english).replace('${0}', '1') : forms.other(english);
        case 'folder_character_count':
            return count === 1 ? '1 character' : undefined;
        case 'scratchpad_summary_coverage':
            // The old second sentence refers to several messages.
            return count === 1 ? undefined : forms.other(english);
        case 'scratchpad_review_all':
        case 'scratchpad_review':
        case 'scratchpad_other_matches_truncated':
        case 'catelier_remove_greetings':
        case 'tags_confirm_delete':
        case 'macro_forget_chat_values':
            return forms.other(english);
    }
}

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
export function formatInterfaceCount(sense, count, i18n, ...additionalValues) {
    const locale = i18n?.getCurrentLocale?.() || 'en';
    const lookup = i18n?.translate;
    const forms = interfaceCounts[sense];
    const category = countCategory(count, locale);
    let frame = category && lookup && forms[category]((_english, key) => lookup('', key));
    if (!frame && lookup) {
        const legacy = legacyCountKey(sense, count, languageOf(locale), forms);
        if (legacy) frame = lookup('', legacy);
    }
    if (!frame) frame = forms[count === 1 ? 'one' : 'other'](english => english);
    return formatLocaleSlots(frame, formatLocaleNumber(count, locale), ...additionalValues);
}

let numberLocale;
let numberFormat;
/** Formats a numeric display slot without changing the value used by the caller. */
export function formatLocaleNumber(value, locale) {
    if (locale !== numberLocale) {
        numberLocale = locale;
        numberFormat = undefined;
        try {
            const candidate = new Intl.NumberFormat(locale);
            if (languageOf(candidate.resolvedOptions().locale) === languageOf(locale)) numberFormat = candidate;
        } catch {
            // Keep raw digits if Intl or the selected language is unavailable.
        }
    }
    return numberFormat ? numberFormat.format(value) : String(value);
}

/** Localises numeric operands while preserving names, identifiers and values supplied as text. */
export function formatInterfaceSlots(pattern, i18n, ...values) {
    const locale = i18n?.getCurrentLocale?.() || 'en';
    return formatLocaleSlots(pattern, ...values.map(value => typeof value === 'number' ? formatLocaleNumber(value, locale) : value));
}
