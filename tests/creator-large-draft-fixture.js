import { createCreatorDraft } from '../public/scripts/creator/model.js';

const WORDS = ['harbour', 'lantern', 'archive', 'salt', 'copper', 'tide', 'oath', 'ledger', 'storm', 'quiet', 'market', 'bell', 'ember', 'glass', 'river', 'guild', 'thread', 'signal', 'orchard', 'stone'];

/** Deterministic prose, unique per seed, so no two entries share text by accident. */
export function fixtureProse(seed, bytes) {
    let state = (seed * 2654435761) >>> 0 || 1;
    const words = [`Record ${seed}.`];
    let length = words[0].length;
    while (length < bytes) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        const word = WORDS[state % WORDS.length];
        words.push(word);
        length += word.length + 1;
    }
    return words.join(' ').slice(0, bytes);
}

function cardEntry(index, content) {
    return {
        id: index, keys: [`place ${index}`, `alias ${index}`], secondary_keys: [], comment: `Place ${index}`, content,
        constant: false, selective: true, insertion_order: 100, enabled: true, position: 'before_char', use_regex: true,
        extensions: { position: 0, exclude_recursion: false, display_index: index, probability: 100, useProbability: true, depth: 4, selectiveLogic: 0, group: '', group_override: false, group_weight: 100, prevent_recursion: false, delay_until_recursion: false, scan_depth: null, match_whole_words: null, use_group_scoring: false, case_sensitive: null, automation_id: '', role: 0, vectorized: false, sticky: 0, cooldown: 0, delay: 0 },
    };
}

/** The editor's form of one lorebook entry, as the World Info importer writes it. */
function worldEntry(entry, uid) {
    return {
        uid, key: [...entry.keys], keysecondary: [...entry.secondary_keys], comment: entry.comment, content: entry.content,
        constant: entry.constant, vectorized: false, selective: entry.selective, selectiveLogic: 0, addMemo: true, order: entry.insertion_order,
        position: 0, disable: !entry.enabled, excludeRecursion: false, preventRecursion: false, delayUntilRecursion: false, probability: 100,
        useProbability: true, depth: 4, group: '', groupOverride: false, groupWeight: 100, scanDepth: null, caseSensitive: null, matchWholeWords: null,
        useGroupScoring: null, automationId: '', role: null, sticky: 0, cooldown: 0, delay: 0, displayIndex: uid, extensions: {},
    };
}

export function convertFixtureBook(book) {
    const data = { entries: {}, originalData: structuredClone(book), originalDataUidMap: {} };
    book.entries.forEach((entry, index) => {
        data.entries[index] = worldEntry(entry, index);
        data.originalDataUidMap[index] = index;
    });
    return data;
}

/**
 * A draft in the shape older Catelier builds saved: a 200-entry portable lorebook kept as the card copy, the imported
 * original and the editable copy (each with its own original), plus a linked lorebook of the same name holding those 200
 * entries and 60 more, kept beside its original. About 14.5 MB of JSON with 26 KB of character text.
 */
export function largeLegacyCreatorDraft({ id = 'large', embeddedEntries = 200, linkedEntries = 260, entryBytes = 7780, characterBytes = 26 * 1024 } = {}) {
    const contents = Array.from({ length: Math.max(embeddedEntries, linkedEntries) }, (_, index) => fixtureProse(index + 1, entryBytes));
    const characterBook = { name: 'Harbour Archive', description: 'Places along the harbour.', scan_depth: 4, token_budget: 2048, recursive_scanning: false, extensions: {}, entries: contents.slice(0, embeddedEntries).map((content, index) => cardEntry(index, content)) };
    const share = Math.floor(characterBytes / 8);
    const card = {
        spec: 'chara_card_v2', spec_version: '2.0',
        data: {
            name: 'Mira Vale', description: fixtureProse(9001, share * 4), personality: fixtureProse(9002, share), scenario: fixtureProse(9003, share),
            first_mes: fixtureProse(9004, share), mes_example: fixtureProse(9005, characterBytes - share * 7), creator_notes: '', system_prompt: '', post_history_instructions: '',
            alternate_greetings: [], tags: ['harbour'], creator: 'Fixture', character_version: '1', character_book: characterBook,
            extensions: { world: 'Harbour Archive', depth_prompt: { prompt: '', depth: 4, role: 'system' } },
        },
    };
    const draft = createCreatorDraft({ id, card, avatar: 'Mira.png', revision: 'card-revision' });
    const embedded = convertFixtureBook(characterBook);
    draft.books.push({ id: 'embedded-book', name: 'Harbour Archive', mode: 'embedded', data: embedded, original: structuredClone(embedded), revision: null });
    const linkedBook = convertFixtureBook({ entries: contents.slice(0, linkedEntries).map((content, index) => cardEntry(index, content)) });
    const linked = { entries: linkedBook.entries };
    draft.books.push({ id: 'linked-book', name: 'Harbour Archive', data: linked, revision: 'book-revision', mode: 'linked', original: structuredClone(linked) });
    return draft;
}
