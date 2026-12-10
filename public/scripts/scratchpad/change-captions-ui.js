/**
 * Scratchpad captions for the page: change titles built from translated frames
 * with names and technical IDs left as written, and the readable activation
 * setting values shown in Review and Change history.
 *
 * Browser-only: the server imports the pure titles through proposals.js, never
 * this module.
 */
import * as i18n from '../i18n.js';
import { formatLocaleNumber, formatLocaleSlots } from '../localization-format.js';
import { changeFromTitleInputs, describeChange } from './change-captions.js';
import { characterFieldPhrase, personaFieldPhrase } from './field-phrases.js';
import { LOREBOOK_FIELD_LABELS, LOREBOOK_POSITIONS, LOREBOOK_ROLES, LOREBOOK_SELECTIVE_LOGIC } from './lorebook-fields.js';

const { t, translate } = i18n;

const NOTE_CAPTIONS = Object.freeze({
    'create-note': () => t`Create note`,
    'append-note': () => t`Add to note`,
    'edit-note-section': () => t`Change note section`,
    'edit-note-selection': () => t`Change note passage`,
    'edit-note-properties': () => t`Change note properties`,
    'publish-note-lore': () => t`Publish note to lore`,
});

const NOTE_TITLE_CAPTIONS = Object.freeze({
    'create-note': title => t`Create note '${title}'`,
    'append-note': title => t`Add to note '${title}'`,
    'edit-note-section': title => t`Change note section '${title}'`,
    'edit-note-selection': title => t`Change note passage '${title}'`,
    'edit-note-properties': title => t`Change note properties '${title}'`,
    'publish-note-lore': title => t`Publish note to lore '${title}'`,
});

/** The title of a proposed change in the current interface language. */
export function describeChangeCaption(change) {
    if (!change || typeof change !== 'object') return '';
    if (change.type === 'preset') {
        const field = change.module ? `${change.module} / ${change.field}` : change.field;
        return t`Edit preset '${change.preset}': ${field}`;
    }
    if (change.type === 'persona' && change.action === 'create') return t`Create persona '${change.name}'`;
    if (change.type === 'persona-note' && change.action === 'create') return t`Create Scenario Note '${change.name}' for ${change.persona}`;
    if (change.type === 'creator') return t`Catelier draft: ${change.name}`;
    if (change.type === 'image') {
        if (change.target === 'persona-note-avatar') return t`New Scenario Note avatar for ${change.persona}`;
        if (change.target === 'persona-avatar') return t`New persona avatar for ${change.persona}`;
        if (change.target === 'avatar') return t`New avatar for ${change.character}`;
        return change.action === 'edit' ? t`Edit an image` : t`Generate an image`;
    }
    if (change.type === 'persona') return t`Change ${change.persona}'s persona ${personaFieldPhrase(change.field)}`;
    if (change.type === 'persona-note') return t`Change ${change.persona}'s Scenario Note ${personaFieldPhrase(change.field)}`;
    if (change.type === 'notebook') {
        const title = typeof change.args?.title === 'string' ? change.args.title : '';
        const caption = NOTE_CAPTIONS[change.action];
        const titled = NOTE_TITLE_CAPTIONS[change.action];
        if (titled && title) return titled(title);
        return caption ? caption() : t`Change note`;
    }
    if (change.type === 'lorebook') {
        if (change.action === 'add') return change.title ? t`New lorebook entry '${change.title}' in ${change.book}` : t`New lorebook entry in ${change.book}`;
        if (change.action === 'edit') return t`Edit lorebook entry ${change.uid} in ${change.book}`;
        return t`Delete lorebook entry ${change.uid} from ${change.book}`;
    }
    if (change.type === 'character') {
        if (change.action === 'create') return t`Create character '${change.character.name}'`;
        if (change.action === 'append') return t`Add alternate greetings to ${change.character}`;
        return t`Change ${change.character}'s ${characterFieldPhrase(change.field)}`;
    }
    if (change.type === 'agent') return t`Change Agent '${change.name || change.agent}': ${change.field}`;
    if (change.type === 'authors-note') return String(change.value ?? '').trim() ? t`Change the Author's Note` : t`Clear the Author's Note`;
    if (change.type === 'regex') return t`Change regex script '${change.name || change.script}': ${change.field}`;
    if (change.type === 'css-snippet') return t`Change CSS snippet '${change.name || change.snippet}': ${change.field}`;
    if (change.type === 'dialogue-color') return t`Change dialogue colour of '${change.character}'`;
    if (change.type === 'mewmory') return change.action === 'create' ? (change.kind === 'entity' ? t`Add NPC reference` : t`Add story event`) : t`Correct memory '${change.record}': ${change.field}`;
    switch (change.action) {
        case 'edit': return t`Rewrite message #${change.message}`;
        case 'insert': return change.after < 0 ? t`Add a message at the start` : t`Add a message after #${change.after}`;
        case 'hide': return t`Hide message #${change.message}`;
        case 'unhide': return t`Show message #${change.message} again`;
        default: return t`Delete message #${change.message}`;
    }
}

/**
 * The title a saved Change history record can show now. Older records fall back
 * to their stored description when their flat inputs cannot name the title.
 */
export function captionFromEntry(entry) {
    if (!entry || typeof entry !== 'object') return '';
    const change = changeFromTitleInputs(entry);
    if (change) {
        try {
            const caption = describeChangeCaption(change);
            if (caption) return caption;
        } catch {
            // A malformed record is shown by its stored description below.
        }
    }
    return typeof entry.description === 'string' ? entry.description : '';
}

/** The title of a saved record for the Undo toast and the history list. */
export function savedChangeCaption(entry) {
    return captionFromEntry(entry) || t`Saved change`;
}

/** English title kept for comparisons and for the model's rehearsal note. */
export { describeChange };

function delayLevel(value) {
    if (value === true) return 1;
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.floor(value);
    return 0;
}

/** One activation value in plain words, with fixed captions translated and authored text raw. */
export function formatLorebookFieldValueForUi(field, value) {
    switch (field) {
        case 'title':
            return value ? String(value) : t`Untitled`;
        case 'keys':
        case 'keysecondary':
            return Array.isArray(value) && value.length ? value.join(', ') : t`None`;
        case 'selective':
        case 'useProbability':
        case 'excludeRecursion':
        case 'preventRecursion':
        case 'groupOverride':
        case 'ignoreBudget':
            return value ? t`Yes` : t`No`;
        case 'constant':
            return value ? t`Always active` : t`Keyword-triggered`;
        case 'disable':
            return value ? t`Disabled` : t`Enabled`;
        case 'caseSensitive':
        case 'matchWholeWords':
        case 'useGroupScoring':
            return value === null ? t`Use global` : value ? t`Yes` : t`No`;
        case 'selectiveLogic':
            return translate(LOREBOOK_SELECTIVE_LOGIC[value] ?? String(value));
        case 'probability':
            return `${formatLocaleNumber(value, i18n.getCurrentLocale?.())}%`;
        case 'position':
            return translate(LOREBOOK_POSITIONS[value] ?? String(value));
        case 'role':
            return value === null ? t`Unset` : translate(LOREBOOK_ROLES[value] ?? String(value));
        case 'outletName':
        case 'group':
            return value ? String(value) : t`None`;
        case 'scanDepth':
            return value === null ? t`Use global setting` : String(value);
        case 'delayUntilRecursion': {
            const level = delayLevel(value);
            return level === 0 ? t`Off` : t`Level ${level}`;
        }
        case 'sticky':
            return value === null ? t`Non-sticky` : String(value);
        case 'cooldown':
            return value === null ? t`No cooldown` : String(value);
        case 'delay':
            return value === null ? t`No delay` : String(value);
        default:
            return String(value ?? '');
    }
}

/** The editor label for an activation field in the current language. */
export function lorebookFieldLabelForUi(field, label = LOREBOOK_FIELD_LABELS[field]) {
    return translate(label ?? '');
}

/**
 * The readable text of a character or lorebook validation refusal. Bounds keep
 * plain digits, as the editor's hints and the old English message did.
 */
export function formatLorebookValidationErrorForUi({ kind, field, limit, min, max, integer, defaultKind }) {
    const number = formatLocaleNumber(limit, i18n.getCurrentLocale?.());
    if (kind === 'keyword-length') return formatLocaleSlots(
        translate('Lorebook keyword length limit for ${0} (characters): ${1}.', 'scoped.scratchpad.lorebook_keyword_limit'), field, number);
    if (kind === 'outletName-length') return formatLocaleSlots(
        translate('Lorebook outletName must be text. Length limit (characters): ${0}.', 'scoped.scratchpad.lorebook_outlet_limit'), number);
    if (kind === 'character-number') {
        const frame = integer
            ? translate('Use a whole number from ${0} to ${1} for ${2}.', 'scoped.scratchpad.character_number_whole')
            : translate('Use a number from ${0} to ${1} for ${2}.', 'scoped.scratchpad.character_number');
        return formatLocaleSlots(frame, String(min), String(max), translate(field));
    }
    if (kind === 'lorebook-nullable-range') {
        const frame = defaultKind === 'off'
            ? translate('Lorebook ${0} must be a whole number from ${1} to ${2}, or null for off.', 'scoped.scratchpad.lorebook_range_off')
            : translate('Lorebook ${0} must be a whole number from ${1} to ${2}, or null for the book default.', 'scoped.scratchpad.lorebook_range_default');
        return formatLocaleSlots(frame, field, String(min), String(max));
    }
    return formatLocaleSlots(translate('Lorebook group must be text. Length limit (characters): ${0}.', 'scoped.scratchpad.lorebook_group_limit'), number);
}

/** Slots helper for a scoped frame with locale-formatted numbers. */
export function formatCaptionSlots(pattern, ...values) {
    return formatLocaleSlots(pattern, ...values.map(value => typeof value === 'number' ? formatLocaleNumber(value, i18n.getCurrentLocale?.()) : value));
}
