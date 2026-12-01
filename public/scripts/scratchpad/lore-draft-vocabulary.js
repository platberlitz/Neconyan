/**
 * The five words Scratchpad writes into a lorebook draft textarea: three header
 * labels and the two boolean words beneath Always active. They are looked up as
 * scoped keys so no short ordinary key (`Keys:`, `yes`, `no`) renames visible
 * text elsewhere on the page.
 *
 * A translation that cannot be parsed back unambiguously is refused as a whole
 * and the English words are used for both writing and reading the draft.
 */
import { translate } from '../i18n.js';
import { normaliseDraftVocabulary } from './proposals.js';
import { ENGLISH_DRAFT_VOCABULARY } from './lore-draft-english.js';

/**
 * Five literal scoped lookups, read at use time so they follow a language load.
 * The catalogue collects a scoped key only from this exact call shape.
 */
function currentVocabulary() {
    return {
        title: translate('Title:', 'scoped.scratchpad.lore_draft_title'),
        keys: translate('Keys:', 'scoped.scratchpad.lore_draft_keys'),
        active: translate('Always active:', 'scoped.scratchpad.lore_draft_active'),
        yes: translate('yes', 'scoped.scratchpad.lore_draft_yes'),
        no: translate('no', 'scoped.scratchpad.lore_draft_no'),
    };
}

/** The vocabulary both formatEntry and parseEntry must use for this page. */
export function loreDraftVocabulary() {
    return normaliseDraftVocabulary(currentVocabulary()) ?? ENGLISH_DRAFT_VOCABULARY;
}
