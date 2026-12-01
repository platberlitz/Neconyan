/**
 * The English header words of a lorebook draft textarea. They are the vocabulary
 * Scratchpad writes when the interface language has no usable translation, and
 * parsing always accepts them beside the current language's words.
 *
 * The object sits under a property named `template`, which the interface
 * catalogue's AST walker treats as code (see codeOnlyKeys in
 * scripts/build-interface-locales.js). That keeps `Title:`, `Keys:`,
 * `Always active:`, `yes` and `no` from becoming ordinary DOM keys, which would
 * rename any visible text spelled the same way.
 */
const RAW = Object.freeze({
    template: Object.freeze({
        titleLabel: 'Title:',
        keysLabel: 'Keys:',
        activeLabel: 'Always active:',
        yesWord: 'yes',
        noWord: 'no',
    }),
}).template;

export const ENGLISH_DRAFT_VOCABULARY = Object.freeze({
    title: RAW.titleLabel,
    keys: RAW.keysLabel,
    active: RAW.activeLabel,
    yes: RAW.yesWord,
    no: RAW.noWord,
});

export const DRAFT_VOCABULARY_KEYS = Object.freeze(['title', 'keys', 'active', 'yes', 'no']);
