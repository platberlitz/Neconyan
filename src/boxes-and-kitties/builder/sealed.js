/**
 * Sealed build privacy helpers:
 * - Public setup view and hidden-field preservation across public saves.
 * - Source/identity-based secret collection (never an expanding blacklist of
 *   everyday phrases) covering hidden character identities (including short
 *   names like Kit or Bo), card filenames/stems/fingerprints, fit notes,
 *   relationship quotes, original private card text, private custom GM source
 *   (`source.json`, never the approved public voiceSheet/house pack), and
 *   sealed spoiler details.
 * - One public interview history: only questions the server marked `open`
 *   (written from public inputs alone), each with the player's own answer. The
 *   browser, `build-questions` and `build-ask` all read this one.
 */

const clone = value => structuredClone(value);

const IDENTITY_STOPWORDS = new Set([
    'a', 'an', 'and', 'are', 'as', 'at', 'be', 'but', 'by', 'do', 'dr', 'du',
    'el', 'for', 'from', 'go', 'had', 'has', 'have', 'he', 'her', 'his', 'if',
    'in', 'into', 'is', 'it', 'its', 'la', 'lady', 'le', 'lord', 'me', 'mr',
    'mrs', 'ms', 'my', 'no', 'not', 'of', 'on', 'onto', 'or', 'our', 'over',
    'she', 'sir', 'so', 'st', 'that', 'the', 'their', 'this', 'to', 'under',
    'up', 'upon', 'us', 'was', 'we', 'were', 'with', 'you', 'your',
]);

const CONTENT_STOPWORDS = new Set([
    ...IDENTITY_STOPWORDS,
    'about', 'after', 'all', 'also', 'always', 'any', 'back', 'been', 'before',
    'being', 'both', 'can', 'could', 'did', 'does', 'doing', 'done', 'down',
    'each', 'even', 'ever', 'few', 'first', 'get', 'gets', 'got', 'here',
    'him', 'how', 'just', 'keep', 'keeps', 'know', 'knows', 'last', 'let',
    'like', 'little', 'long', 'made', 'make', 'makes', 'many', 'may', 'might',
    'more', 'most', 'much', 'must', 'never', 'new', 'next', 'now', 'off',
    'old', 'one', 'only', 'other', 'out', 'own', 'part', 'put', 'quite',
    'really', 'right', 'said', 'same', 'say', 'says', 'see', 'sees', 'seem',
    'should', 'since', 'some', 'still', 'such', 'take', 'takes', 'tell',
    'than', 'them', 'then', 'there', 'these', 'they', 'thing', 'things',
    'think', 'those', 'through', 'time', 'too', 'two', 'very', 'want', 'way',
    'well', 'what', 'when', 'where', 'which', 'while', 'who', 'whom', 'why',
    'will', 'would', 'yet',
]);

const SAFE_VOICE_REASONS = new Set([
    'aborted',
    'checks_failed',
    'context_too_small',
    'empty',
    'fallback',
    'gm_voice_failed',
    'invalid_json',
    'invalid_shape',
    'model_error',
    'no_model',
    'not_connected',
    'rate_limited',
    'sealed_secret',
    'timeout',
    'unavailable',
]);

const IDENTITY_KEYS = new Set(['alias', 'aliases', 'name', 'names']);

const SHORT_SECRET_KEYS = new Set([
    'alibi', 'asWritten', 'clue', 'evidence', 'fit', 'lie', 'motive',
    'objective', 'proposed', 'secret', 'threat', 'truth', 'twist',
]);

const SKIP_PART_KEYS = new Set([
    'by', 'chapter', 'covered', 'decision', 'focus', 'genre', 'id', 'kind',
    'length', 'locked', 'mood', 'part', 'role', 'sceneId', 'script', 'slot',
    'status', 'step', 'style', 'tier', 'trait', 'updatedAt',
]);

const PUBLIC_PREMISE_KEYS = new Set(['title', 'pitch', 'genre', 'length']);

const norm = value => String(value ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
const escapeRe = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordsOf = value => norm(value).match(/[a-z0-9]+(?:'[a-z0-9]+)?/g) ?? [];

/** Whether a build keeps to the rules in this file. A sealed campaign shows and saves its interview and setup as stored. */
export const isSealedKamige = build => build?.sealed === true && build.kind === 'kamige';

/** Whether a question belongs to the public history: written here from public inputs, never imported or unverified. */
const isPublicQuestion = (round, question) => round?.imported !== true && question?.open === true;

/** Whether a sealed build's round holds anything its player may see. */
export function isPublicRound(round) {
    return Array.isArray(round?.questions) && round.questions.some(question => isPublicQuestion(round, question));
}

export function publicRoundCount(interview) {
    return (interview?.rounds ?? []).filter(isPublicRound).length;
}

/** Public words the player themselves wrote or chose in the open brief/premise. */
function publicCorpus(build) {
    const pieces = [
        build?.title,
        build?.brief?.pitch,
        build?.brief?.genre,
        build?.brief?.length,
        build?.brief?.tone,
        build?.brief?.notes,
        build?.parts?.premise?.value?.title,
        build?.parts?.premise?.value?.pitch,
        build?.parts?.premise?.value?.genre,
        build?.parts?.premise?.value?.length,
    ];
    for (const ref of build?.brief?.references ?? []) pieces.push(ref);
    const full = norm(pieces.filter(Boolean).join(' '));
    const words = new Set(wordsOf(full));
    const shingles = new Set();
    const list = wordsOf(full);
    for (let i = 0; i + 4 <= list.length; i += 1) {
        shingles.add(list.slice(i, i + 4).join(' '));
    }
    return { full, words, shingles };
}

/**
 * Strips private fields from `setup` for a sealed build view while keeping
 * every public setup choice (`gm`, `gmInStory`, `persona`, `powers`, `lore`,
 * `tier`, `length`, `webSearch`, `prose`, `story`, `sheet`, `levels`,
 * `chatroom.enabled`, `chatroom.style`) and the opaque `castSelection`
 * reference (`id`, `revision`, `manifestHash`) without `people`.
 * Only clears fields that already exist so existing campaign fixture bytes stay exact.
 */
export function publicSetup(setup) {
    if (!setup || typeof setup !== 'object') return setup;
    const shown = clone(setup);
    if (shown.castSelection && typeof shown.castSelection === 'object') {
        delete shown.castSelection.people;
    }
    if (shown.castFit && typeof shown.castFit === 'object') {
        shown.castFit = {};
    }
    if (Object.hasOwn(shown, 'invited')) {
        shown.invited = [];
    }
    if (shown.chatroom && typeof shown.chatroom === 'object' && Array.isArray(shown.chatroom.extraCards)) {
        shown.chatroom.extraCards = [];
    }
    delete shown.source;
    return shown;
}

/**
 * Merges a player's public setup edit onto the stored sealed build's setup so
 * private fields hidden by `publicSetup` survive public saves untouched.
 */
export function mergeSealedSetup(currentSetup, incomingSetup) {
    if (!incomingSetup || typeof incomingSetup !== 'object') return incomingSetup;
    const next = clone(incomingSetup);
    const prev = currentSetup && typeof currentSetup === 'object' ? currentSetup : {};
    if (prev.castFit && typeof prev.castFit === 'object' && Object.keys(prev.castFit).length) {
        next.castFit = clone(prev.castFit);
    }
    if (Array.isArray(prev.invited) && prev.invited.length) {
        next.invited = clone(prev.invited);
    }
    if (prev.castSelection?.people?.length && next.castSelection && next.castSelection.id === prev.castSelection.id) {
        next.castSelection = { ...next.castSelection, people: clone(prev.castSelection.people) };
    }
    if (prev.chatroom?.extraCards?.length) {
        const room = next.chatroom && typeof next.chatroom === 'object' ? next.chatroom : { enabled: false, style: 'in-world' };
        next.chatroom = { ...room, extraCards: clone(prev.chatroom.extraCards) };
    }
    return next;
}

/**
 * Collects sealed-secret matchers grounded strictly in the build's hidden
 * sources and identities:
 * - `identities`: word-boundary patterns for hidden character/place names
 *   (including short names >= 2 chars like `Bo` or `Kit`) and card stems.
 * - `literals`: exact case-insensitive substrings for filenames, hashes,
 *   fit-note/source markers, and distinctive mixed-case/hyphenated tokens.
 * - `phrases`: short verbatim private fields (fit notes, relationship quotes,
 *   cast secrets, short private card/source lines) with >= 1 content word.
 * - `shingles`: normalized 4-word windows (with >= 2 content words) from
 *   private card text, private GM `source.json`, and sealed parts.
 * - `sentences`: every complete private sentence, however short and plain
 *   ('The ring is fake.').
 *
 * Never treats the approved public GM voiceSheet/pack (`gm.pack`) or everyday
 * 2-3 word phrases from story prose as secrets.
 */
export function sealedSecrets(build, extra = {}) {
    const pub = publicCorpus(build);
    const identities = new Set();
    const literals = new Set();
    const phrases = new Set();
    const shingles = new Set();
    const sentences = new Set();
    const publicWords = ` ${wordsOf(pub.full).join(' ')} `;

    // `whole` also takes a line that ends without a full stop; labels and titles of a part are left alone.
    const addSentences = (raw, { whole = false } = {}) => {
        if (typeof raw !== 'string') return;
        for (const [, piece, end] of raw.matchAll(/([^.!?…\r\n]+)([.!?…]*)/g)) {
            if (end ? end.includes('?') : !whole) continue;
            const list = wordsOf(piece);
            const content = list.filter(word => !CONTENT_STOPWORDS.has(word)).length;
            if (list.length < 3 ? content < 2 : content < 1) continue;
            const sentence = list.join(' ');
            if (!publicWords.includes(` ${sentence} `)) sentences.add(sentence);
        }
    };

    const addLiteral = raw => {
        const text = norm(raw);
        if (text.length < 4) return;
        if (pub.full.includes(text)) return;
        literals.add(text);
    };

    const addIdentity = raw => {
        if (typeof raw !== 'string') return;
        const cleaned = norm(raw.replace(/\.[^.\s/\\]{2,5}$/i, '').replace(/[_-]+/g, ' '));
        if (cleaned.length >= 2 && !IDENTITY_STOPWORDS.has(cleaned) && !pub.full.includes(cleaned)) {
            identities.add(cleaned);
        }
        for (const token of cleaned.split(/[^a-z0-9]+/)) {
            if (token.length < 2) continue;
            if (IDENTITY_STOPWORDS.has(token) || pub.words.has(token)) continue;
            identities.add(token);
        }
    };

    const addCardKey = raw => {
        if (typeof raw !== 'string' || !raw.trim()) return;
        const trimmed = raw.trim();
        addLiteral(trimmed);
        const base = trimmed.split('/').pop() ?? trimmed;
        addLiteral(base);
        const stem = base.replace(/\.[^.]{2,5}$/i, '');
        if (stem && stem.length >= 2) {
            if (/[-_\s]/.test(stem)) addLiteral(stem);
            else addIdentity(stem);
        }
    };

    const addHash = raw => {
        if (typeof raw !== 'string') return;
        const trimmed = raw.trim();
        if (trimmed.length >= 8) addLiteral(trimmed);
        if (trimmed.length >= 16) addLiteral(trimmed.slice(0, 12));
    };

    const addDistinctiveTokens = (raw, { proper = false } = {}) => {
        if (typeof raw !== 'string') return;
        // Tokens with digits, hyphens, underscores, or internal capitals (e.g. SaffronWeatherVane, FIT-MARK-SECRET, CARD-PRIVATE-42).
        const matches = raw.match(/[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)+|[A-Za-z]*[a-z][A-Z][A-Za-z0-9]*|[A-Za-z]+[0-9][A-Za-z0-9]*|[0-9]+[A-Za-z][A-Za-z0-9]*/g) ?? [];
        for (const token of matches) {
            const lower = token.toLowerCase();
            if (lower.length < 4 || pub.full.includes(lower)) continue;
            // Skip plain ordinal/clock words like "1st", "2nd", "10pm" unless longer.
            if (/^\d+(st|nd|rd|th|am|pm)$/i.test(lower)) continue;
            literals.add(lower);
        }
        if (!proper) return;
        // Non-sentence-initial capitalized proper names inside private card/GM/fit prose (e.g. "married to Rowan").
        const midProper = raw.match(/(?<=[a-z,;:]\s+)[A-Z][a-z]{2,}\b/g) ?? [];
        for (const word of midProper) {
            const lower = word.toLowerCase();
            if (CONTENT_STOPWORDS.has(lower) || pub.words.has(lower)) continue;
            identities.add(lower);
        }
    };

    const addShingles = raw => {
        if (typeof raw !== 'string') return;
        const list = wordsOf(raw);
        for (let i = 0; i + 4 <= list.length; i += 1) {
            const slice = list.slice(i, i + 4);
            const nonPublicContent = slice.filter(word => !CONTENT_STOPWORDS.has(word) && !pub.words.has(word)).length;
            if (nonPublicContent < 3) continue;
            const window = slice.join(' ');
            if (pub.shingles.has(window)) continue;
            shingles.add(window);
        }
    };

    const addShortPrivate = raw => {
        if (typeof raw !== 'string') return;
        addDistinctiveTokens(raw, { proper: true });
        addShingles(raw);
        addSentences(raw, { whole: true });
        const text = norm(raw);
        if (text.length < 6 || pub.full.includes(text)) return;
        const list = wordsOf(text);
        const contentCount = list.filter(word => !CONTENT_STOPWORDS.has(word)).length;
        if (list.length <= 6 && contentCount >= 1) phrases.add(text);
    };

    const addPrivateProse = raw => {
        if (typeof raw !== 'string' || !raw.trim()) return;
        addDistinctiveTokens(raw, { proper: true });
        addShingles(raw);
        addSentences(raw, { whole: true });
        for (const piece of raw.split(/\r?\n+/)) {
            const text = norm(piece);
            if (text.length < 8 || pub.full.includes(text)) continue;
            const list = wordsOf(text);
            const contentCount = list.filter(word => !CONTENT_STOPWORDS.has(word)).length;
            if (list.length <= 5 && contentCount >= 2) phrases.add(text);
        }
    };

    const addPartProse = (raw, { whole = false } = {}) => {
        if (typeof raw !== 'string' || !raw.trim()) return;
        addDistinctiveTokens(raw);
        addShingles(raw);
        addSentences(raw, { whole });
    };

    // 1. Hidden setup fields: castSelection.people, castFit, invited, chatroom.extraCards.
    const setup = build?.setup ?? {};
    for (const person of setup.castSelection?.people ?? []) {
        addIdentity(person?.name);
        addCardKey(person?.key);
        for (const entry of person?.was ?? []) {
            addHash(entry?.cardHash);
            for (const check of entry?.checks ?? []) for (const words of [check?.asWritten, check?.proposed, ...(check?.passages ?? [])]) addShortPrivate(words);
        }
    }
    for (const [key, fit] of Object.entries(setup.castFit ?? {})) {
        addCardKey(key);
        addShortPrivate(fit);
    }
    for (const item of setup.invited ?? []) {
        addIdentity(item?.name);
        addHash(item?.fingerprint);
        addShortPrivate(item?.fit);
    }
    for (const card of setup.chatroom?.extraCards ?? []) {
        addCardKey(card?.key);
        addIdentity(card?.name);
        addHash(card?.cardHash);
    }

    if (setup.source) {
        addCardKey(setup.source.card);
        addIdentity(setup.source.name);
        addHash(setup.source.fingerprint);
    }

    // 2. Hidden character checks (relationship quotes, proposals, card keys/hashes).
    for (const check of build?.interview?.characterChecks ?? []) {
        addCardKey(check?.subject?.key);
        addHash(check?.subject?.cardHash);
        addShortPrivate(check?.asWritten);
        for (const passage of check?.passages ?? []) addShortPrivate(passage);
        addShortPrivate(check?.proposed);
    }

    // 3. Hidden bonded list from brief.kamige.bonded.
    for (const id of build?.brief?.kamige?.bonded ?? []) {
        if (typeof id === 'string' && id !== 'gm') addLiteral(id);
    }

    // 4. Extra loaded private sources: cast selection items, disk character cards, private custom GM source.json ONLY.
    for (const item of extra.selection?.items ?? []) {
        addCardKey(item?.key);
        addIdentity(item?.name);
        addHash(item?.cardHash);
    }
    for (const person of extra.selection?.people ?? []) {
        addIdentity(person?.name);
        addCardKey(person?.key);
    }
    for (const card of extra.cards ?? []) {
        addCardKey(card?.key);
        addIdentity(card?.name);
        addHash(card?.cardHash);
        addShortPrivate(card?.fit);
        addPrivateProse(card?.text);
        addPrivateProse(card?.description);
        addPrivateProse(card?.personality);
        addPrivateProse(card?.scenario);
        addPrivateProse(card?.firstMes);
    }
    // IMPORTANT: Only private custom GM source.json (`extra.gm.source`) is secret.
    // Approved public GM `voiceSheet`, `displayName`, and house directives (`gm.pack`) are NEVER secrets.
    const gmSource = extra.gm?.source ?? null;
    if (gmSource && typeof gmSource === 'object') {
        const walkGmSource = value => {
            if (!value) return;
            if (typeof value === 'string') {
                addPrivateProse(value);
                return;
            }
            if (Array.isArray(value)) {
                for (const item of value) walkGmSource(item);
                return;
            }
            if (typeof value === 'object') {
                for (const [k, v] of Object.entries(value)) {
                    if (k === 'cardHash' || k === 'hash') addHash(v);
                    else if (k === 'key' || k === 'filename' || k === 'file' || k === 'avatar') addCardKey(v);
                    else walkGmSource(v);
                }
            }
        };
        walkGmSource(gmSource);
        if (typeof extra.gm?.text === 'string') addPrivateProse(extra.gm.text);
        addHash(extra.gm?.cardHash);
    }

    // 5. Sealed parts (premise non-public fields + all other parts).
    const PERSON_PARTS = new Set(['cast', 'ally', 'people']);
    const PERSON_ONLY_KEYS = new Set(['alias', 'aliases']);
    const walkParts = (value, partName = '', key = '') => {
        if (!value) return;
        if (typeof value === 'string') {
            if (SKIP_PART_KEYS.has(key)) return;
            if (PERSON_ONLY_KEYS.has(key) || (PERSON_PARTS.has(partName) && IDENTITY_KEYS.has(key))) addIdentity(value);
            else if (SHORT_SECRET_KEYS.has(key)) addShortPrivate(value);
            else addPartProse(value, { whole: partName === 'facts' && key === 'text' });
            return;
        }
        if (Array.isArray(value)) {
            for (const item of value) walkParts(item, partName, key);
            return;
        }
        if (typeof value === 'object') {
            for (const [k, v] of Object.entries(value)) {
                if (SKIP_PART_KEYS.has(k)) continue;
                walkParts(v, partName, k);
            }
        }
    };
    for (const [partName, record] of Object.entries(build?.parts ?? {})) {
        const val = record?.value;
        if (!val || typeof val !== 'object') continue;
        if (partName === 'premise') {
            for (const [k, v] of Object.entries(val)) {
                if (!PUBLIC_PREMISE_KEYS.has(k)) walkParts(v, partName, k);
            }
            continue;
        }
        walkParts(val, partName, partName);
    }

    const identityPatterns = [...identities].map(token => new RegExp(`(?<![a-z0-9])${escapeRe(token)}(?![a-z0-9])`, 'i'));
    return {
        identityPatterns,
        literals: [...literals],
        phrases: [...phrases],
        shingles,
        sentences: [...sentences],
    };
}

/** Whether `text` leaks any sealed secret (identity, literal marker, short private field, whole sentence, or 4-word shingle). */
export function hasSealedSecret(text, secrets) {
    if (typeof text !== 'string' || !text.trim() || !secrets) return false;
    const lowered = norm(text);
    for (const pattern of secrets.identityPatterns ?? []) {
        if (pattern.test(lowered)) return true;
    }
    for (const needle of secrets.literals ?? []) {
        if (lowered.includes(needle)) return true;
    }
    for (const phrase of secrets.phrases ?? []) {
        if (lowered.includes(phrase)) return true;
    }
    const list = wordsOf(lowered);
    if (secrets.sentences?.length) {
        const spoken = ` ${list.join(' ')} `;
        if (secrets.sentences.some(sentence => spoken.includes(` ${sentence} `))) return true;
    }
    if (secrets.shingles?.size) {
        for (let i = 0; i + 4 <= list.length; i += 1) {
            if (secrets.shingles.has(list.slice(i, i + 4).join(' '))) return true;
        }
    }
    return false;
}

/** Sanitises a sealed round's `voiceFailed` value to an allowlisted safe code (never arbitrary text). */
export function publicVoiceFailed(voiceFailed) {
    if (typeof voiceFailed !== 'string' || !voiceFailed.trim()) return null;
    return SAFE_VOICE_REASONS.has(voiceFailed) ? voiceFailed : 'checks_failed';
}

/**
 * Leaves out what was hidden only for words a character check no longer quotes,
 * so an edited card never brings its old secrets into view. A question the
 * player has answered was already seen, and stays. What the player was never
 * shown is hidden by more than its words, and stays on disk as it is.
 */
export function withoutRetiredWords(interview, before, after) {
    const retired = text => hasSealedSecret(text, before) && !hasSealedSecret(text, after);
    return {
        ...interview,
        rounds: (interview.rounds ?? []).map(round => (!isPublicRound(round) ? round : {
            ...round,
            greeting: retired(round.greeting) ? '' : round.greeting,
            questions: (round.questions ?? []).filter(question => !isPublicQuestion(round, question) || question.answerBy === 'player' || !retired(question.plain)).map(question => (!isPublicQuestion(round, question) ? question : {
                ...question,
                voiced: retired(question.voiced) ? null : question.voiced,
                suggestions: (question.suggestions ?? []).filter(item => !retired(item)),
            })),
        })),
    };
}

/** The answer the player gave here, or nothing when its origin is unknown. */
function shownAnswer(question) {
    return question.answerBy === 'player' && typeof question.answer === 'string' ? question.answer : '';
}

/** Filters model-generated questions for a sealed build before landing them. */
export function filterSealedQuestions(questions, secrets) {
    return (questions ?? [])
        .filter(q => q && !hasSealedSecret(q.plain, secrets))
        .map(q => ({
            ...q,
            suggestions: (q.suggestions ?? []).filter(item => !hasSealedSecret(item, secrets)),
        }));
}

/**
 * The public interview history of a sealed build, the one source for every
 * browser response and both question-writing prompts:
 * - Holds only questions marked `open`. Imported and unverified old rounds stay
 *   private on disk, whatever they say.
 * - An open question was checked when it landed, so it stays with its answer
 *   even if the story later uses the same words.
 * - Shows an answer only when the player gave it here (`answerBy: 'player'`),
 *   word for word, and leaves the marks themselves out.
 * - Drops an unsuitable `voiced` line or `greeting`, which leaves the plain
 *   question, and always hides `characterChecks`.
 */
export function publicInterview(interview, secrets) {
    const rounds = [];
    for (const round of interview?.rounds ?? []) {
        if (!isPublicRound(round)) continue;
        const questions = [];
        for (const question of round.questions ?? []) {
            if (!isPublicQuestion(round, question)) continue;
            const voiced = question.voiced && !hasSealedSecret(question.voiced, secrets) ? question.voiced : null;
            const suggestions = (question.suggestions ?? []).filter(item => !hasSealedSecret(item, secrets));
            questions.push({
                id: question.id,
                plain: question.plain,
                voiced,
                suggestions,
                answer: shownAnswer(question),
                skipped: question.skipped === true,
            });
        }
        const greeting = round.greeting && !hasSealedSecret(round.greeting, secrets) ? round.greeting : '';
        rounds.push({
            id: round.id,
            step: round.step,
            askedBy: round.askedBy ? clone(round.askedBy) : null,
            greeting,
            voiceFailed: publicVoiceFailed(round.voiceFailed),
            questions,
        });
    }
    return { rounds, characterChecks: [] };
}

/**
 * Applies a player's sealed interview save onto the stored interview:
 * - Matches strictly by `(round.id, question.id)` against questions currently
 *   visible in the sealed public view (`publicInterview`).
 * - Edits ONLY `answer` and `skipped` on those visible questions, stamping
 *   `answerBy: 'player'` for a non-empty answer the player wrote. An answer sent
 *   back as it was shown changes nothing.
 * - Preserves every hidden round, hidden question, server-authored `plain`,
 *   `voiced`, `suggestions`, `greeting`, `askedBy`, `voiceFailed`, and
 *   `characterChecks` privately on disk untouched.
 */
export function patchSealedInterview(currentInterview, incomingInterview, secrets) {
    const stored = currentInterview ?? { rounds: [], characterChecks: [] };
    if (!incomingInterview || typeof incomingInterview !== 'object' || Array.isArray(incomingInterview)) {
        return clone(stored);
    }
    const visible = publicInterview(stored, secrets);
    const visibleKeys = new Set();
    for (const round of visible.rounds) {
        for (const q of round.questions) visibleKeys.add(`${round.id}\0${q.id}`);
    }
    const incomingByKey = new Map();
    for (const round of Array.isArray(incomingInterview.rounds) ? incomingInterview.rounds : []) {
        if (!round || typeof round.id !== 'string') continue;
        for (const q of Array.isArray(round.questions) ? round.questions : []) {
            if (!q || typeof q.id !== 'string') continue;
            incomingByKey.set(`${round.id}\0${q.id}`, q);
        }
    }
    const rounds = (stored.rounds ?? []).map(round => ({
        ...clone(round),
        questions: (round.questions ?? []).map(question => {
            const key = `${round.id}\0${question.id}`;
            if (!visibleKeys.has(key) || !isPublicQuestion(round, question)) return clone(question);
            const sent = incomingByKey.get(key);
            if (!sent) return clone(question);
            const nextSkipped = typeof sent.skipped === 'boolean' ? sent.skipped : question.skipped === true;
            const out = { ...clone(question), skipped: nextSkipped };
            if (typeof sent.answer !== 'string' || sent.answer === shownAnswer(question)) return out;
            out.answer = sent.answer;
            if (sent.answer.trim()) out.answerBy = 'player';
            else delete out.answerBy;
            return out;
        }),
    }));
    return {
        rounds,
        characterChecks: clone(stored.characterChecks ?? []),
    };
}

/**
 * The public history as both question-writing prompts read it: each plain
 * question with the player's answer word for word, or that it was skipped.
 */
export function sealedAnswers(build, secrets) {
    return publicInterview(build?.interview, secrets).rounds.flatMap(round => round.questions
        .map(({ plain, answer, skipped }) => ({ plain, answer: skipped ? '' : answer, skipped })));
}

/**
 * Material for a sealed build's `build-questions` step, listed field by field
 * so nothing private comes along with it: the open brief, the player's own
 * persona, the public history and the kamige's open choices.
 */
export function sealedMaterial(material, build, secrets) {
    const brief = material.brief ? clone(material.brief) : {};
    if (brief.kamige && typeof brief.kamige === 'object') {
        delete brief.kamige.bonded;
    }
    return {
        brief,
        persona: material.persona ?? null,
        cards: [],
        invited: [],
        castMissing: [],
        castFit: {},
        gm: null,
        checks: [],
        lore: [],
        notes: [],
        answers: sealedAnswers(build, secrets),
        kamige: material.kamige
            ? {
                focus: material.kamige.focus,
                bonds: material.kamige.bonds,
                meters: Array.isArray(material.kamige.meters) ? clone(material.kamige.meters) : [],
                loops: material.kamige.loops,
            }
            : null,
    };
}

/** Sanitises job reports/errors/notices for sealed builds so no extra field leaks secrets. */
export function publicSealedReport(report, secrets) {
    if (!report || typeof report !== 'object') return report;
    const next = clone(report);
    if (Array.isArray(next.failed)) {
        next.failed = next.failed.map(entry => {
            if (!entry || typeof entry !== 'object') return entry;
            const out = { ...entry };
            delete out.scenes;
            if (typeof out.detail === 'string' && hasSealedSecret(out.detail, secrets)) delete out.detail;
            if (typeof out.message === 'string' && hasSealedSecret(out.message, secrets)) out.message = 'This step could not finish.';
            return out;
        });
    }
    // Why the Game Master's wording failed is told by its code alone, never by the error's own words.
    if (next.voice && typeof next.voice === 'object') {
        delete next.voice.detail;
        if (next.voice.reason) next.voice.reason = publicVoiceFailed(next.voice.reason);
    }
    if (Array.isArray(next.notes)) {
        // Which card a sealed story came from, and how it was used, is not told either.
        next.notes = next.notes.filter(item => typeof item !== 'string' || !(item.startsWith('source_') || hasSealedSecret(item, secrets)));
    }
    if (Array.isArray(next.warnings)) {
        next.warnings = next.warnings.filter(item => typeof item !== 'string' || !hasSealedSecret(item, secrets));
    }
    if (typeof next.error === 'string' && hasSealedSecret(next.error, secrets)) {
        next.error = 'This run could not finish.';
    }
    return next;
}
