import { translate } from '../i18n.js';
import { uiText } from '../ui-text.js';
import { h } from './dom.js';

/* The user's own words inside interface sentences. The run-time localiser (ui-localization.js) translates any
   visible text it can match, so the user's words are marked with data-i18n-ignore and the interface wording
   around them is translated here, once, instead. */

/** The user's words as written, in a span the run-time localiser leaves alone. */
function userWords(value) {
    return h('span', { text: String(value ?? ''), 'data-i18n-ignore': '' });
}

/**
 * An interface sentence holding the user's words, written as a tag: userPhrase`Edit ${key}`.
 * The sentence is translated whole through its ${n} key, as t`` does, so each language keeps its own word order;
 * the user's words go in as written. Both are marked, so the run-time localiser does not translate them again.
 * A value may itself be a phrase. Returns one span, so the sentence stays one item in a flex row.
 */
export function userPhrase(strings, ...values) {
    const key = strings.reduce((sentence, part, index) => sentence + part + (index < values.length ? `\${${index}}` : ''), '');
    const trimmed = key.trim();
    const translated = trimmed ? key.replace(trimmed, () => translate(trimmed)) : key;
    const placed = new Set();
    return h('span', {}, translated.split(/\$\{(\d+)\}/).map((part, index) => {
        if (index % 2) {
            const value = values[Number(part)];
            if (value === null || typeof value !== 'object') return userWords(value);
            // A translation may use a placeholder twice; a node can only stand in one place, so the second use is a copy.
            if (placed.has(value) && value.cloneNode) return value.cloneNode(true);
            placed.add(value);
            return value;
        }
        return part.trim() ? h('span', { text: part, 'data-i18n-ignore': '' }) : part;
    }).filter(Boolean));
}

/**
 * A selection's label from the server (src/notebooks/lore.js selectorLabel). Only the selector's kind tells a whole-note selection
 * ('Whole note', interface wording) from a heading the user named 'Whole note', so the label is translated only for kind 'note';
 * a heading path or block id is shown as written.
 */
export function regionLabel(selector, label) {
    return selector?.kind === 'note' ? translate('Whole note') : label;
}

/** The server's proposal label ('Create note: <title>' and so on, src/notebooks/assistant.js) as a phrase; any other label is shown as written. */
export function proposalLabel(summary) {
    const { operation, label = '', noteTitle } = summary ?? {};
    if (typeof noteTitle === 'string') {
        if (operation === 'create' && label === `Create note: ${noteTitle}`) return userPhrase`Create note: ${noteTitle}`;
        if (operation === 'append' && label === `Add to note: ${noteTitle}`) return userPhrase`Add to note: ${noteTitle}`;
        if (operation === 'edit' && label === `Change note: ${noteTitle}`) return userPhrase`Change note: ${noteTitle}`;
        // 21 is the length of 'Publish to lore: ' and ' to ' around the title; the label must then match exactly.
        const book = label.slice(noteTitle.length + 21);
        if (operation === 'publish' && label === `Publish to lore: ${noteTitle} to ${book}`) return userPhrase`Publish to lore: ${noteTitle} to ${book}`;
    }
    return userWords(label);
}

/* Sentences that begin with the user's words. They are written with userPhrase where they are shown; the catalogue does not
   collect a frame that begins with a placeholder, so each is listed here once. */
export const PHRASE_FRAMES = [
    uiText('${0} (${1}), used by ${2} note(s)'),
    uiText('${0}: more than one note matches.'),
    uiText('${0}: no note with this name yet.'),
    uiText('${0} → ${1}: entry ${2}'),
    uiText('${0} (not saved yet)'),
    uiText('${0}: pinned, about ${1} tokens'),
    uiText('${0}: reference, about ${1} tokens'),
    uiText('${0}: ${1}, about ${2} tokens'),
    uiText('${0} (pinned, revision ${1})'),
    uiText('${0} (reference, revision ${1})'),
    uiText('${0} (${1}, revision ${2})'),
];

// The saved reason codes stay English; only what the page shows is worded here.
const VERSION_REASONS = {
    create: () => translate('created', 'scoped.notebooks.version_create'),
    edit: () => translate('edited', 'scoped.notebooks.version_edit'),
    checkpoint: () => translate('kept automatically', 'scoped.notebooks.version_checkpoint'),
    move: () => translate('moved', 'scoped.notebooks.version_move'),
    'link-update': () => translate('links updated', 'scoped.notebooks.version_link_update'),
    'before-trash': () => translate('before it went to the trash', 'scoped.notebooks.version_before_trash'),
    restore: () => translate('restored', 'scoped.notebooks.version_restore'),
    'restore-copy': () => translate('restored as a copy', 'scoped.notebooks.version_restore_copy'),
    import: () => translate('imported', 'scoped.notebooks.version_import'),
    'import-update': () => translate('updated by an import', 'scoped.notebooks.version_import_update'),
    capture: () => translate('saved from chat', 'scoped.notebooks.version_capture'),
    'lore-pull': () => translate('updated from lore', 'scoped.notebooks.version_lore_pull'),
    'lore-copy': () => translate('copied from lore', 'scoped.notebooks.version_lore_copy'),
    assistant: () => translate('changed by the assistant', 'scoped.notebooks.version_assistant'),
    'external-change': () => translate('changed outside Neconyan', 'scoped.notebooks.version_external_change'),
    'external-create': () => translate('added outside Neconyan', 'scoped.notebooks.version_external_create'),
    'canvas-create': () => translate('canvas created', 'scoped.notebooks.version_canvas_create'),
    'canvas-edit': () => translate('canvas edited', 'scoped.notebooks.version_canvas_edit'),
    'canvas-restore': () => translate('canvas restored', 'scoped.notebooks.version_canvas_restore'),
};

/** Why a version of a note or canvas was kept, in words. A code this page does not know is shown as it is. */
export function versionReason(code) {
    return Object.hasOwn(VERSION_REASONS, code) ? VERSION_REASONS[code]() : code;
}

// Codes from src/notebooks/transfer.js (an import) and src/notebooks/store.js (a notebook check).
const LEFT_OUT_REASONS = {
    'application-folder': () => translate('application folder', 'scoped.notebooks.left_application_folder'),
    hidden: () => translate('hidden', 'scoped.notebooks.left_hidden'),
    'nested-archive': () => translate('nested archive', 'scoped.notebooks.left_nested_archive'),
    'unsupported-type': () => translate('unsupported type', 'scoped.notebooks.left_unsupported_type'),
    'too-large': () => translate('too large', 'scoped.notebooks.left_too_large'),
    'unsafe-name': () => translate('unsafe name', 'scoped.notebooks.left_unsafe_name'),
    'not-utf8': () => translate('not utf8', 'scoped.notebooks.left_not_utf8'),
    binary: () => translate('binary', 'scoped.notebooks.left_binary'),
    'type-mismatch': () => translate('type mismatch', 'scoped.notebooks.left_type_mismatch'),
    'too-many-notes': () => translate('too many notes', 'scoped.notebooks.left_too_many_notes'),
    'too-deep': () => translate('inside too many folders', 'scoped.notebooks.skipped_too_deep'),
    symlink: () => translate('a link, not a file', 'scoped.notebooks.skipped_symlink'),
    hardlink: () => translate('the same file exists under another name', 'scoped.notebooks.skipped_hardlink'),
    unreadable: () => translate('could not be read', 'scoped.notebooks.skipped_unreadable'),
};

/** Why a file was left out, in words. A code this page does not know is shown as the caller words it. */
export function leftOutReason(code, unknown = code) {
    return Object.hasOwn(LEFT_OUT_REASONS, code) ? LEFT_OUT_REASONS[code]() : unknown;
}
