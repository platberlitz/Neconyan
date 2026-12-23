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
