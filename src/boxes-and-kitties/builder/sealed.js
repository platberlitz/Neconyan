// Privacy boundary for sealed builds: what a sealed screen and sealed
// interview planner may see, and what must stay hidden until the campaign ends.
// Intended public setup choices (GM choice, length, tier, persona, lore,
// chatroom mode/style) and opaque selection references remain visible; hidden
// cast identities, card filenames, fit notes, relationship quotes, private card
// text and spoiler details never cross out.

import { flatWords } from '../modules/build-shared.js';

const clone = value => (value === undefined ? undefined : structuredClone(value));

const PUBLIC_PREMISE_KEYS = new Set(['title', 'pitch', 'genre', 'length']);
const IDENTITY_KEYS = new Set(['name', 'speaker', 'witness', 'culprit', 'victim', 'suspect', 'person', 'target', 'partner', 'character', 'bonded']);
const FILE_KEYS = new Set(['key', 'avatar', 'file', 'filename', 'cardKey', 'cardHash', 'fingerprint']);
const SKIP_VALUE_KEYS = new Set(['id', 'status', 'kind', 'part', 'focus', 'mode', 'script', 'type', 'role', 'tone', 'phase', 'at', 'revision', 'saveId', 'manifestHash', 'decision', 'trait', 'pattern', 'turn', 'slot', 'route', 'sceneId', 'branch', 'color', 'colour']);
const GENERIC_WORDS = new Set([
    'lady', 'lord', 'miss', 'doctor', 'captain', 'father', 'mother', 'sister', 'brother',
    'king', 'queen', 'prince', 'princess', 'duke', 'duchess', 'count', 'baron', 'inspector',
    'detective', 'constable', 'vicar', 'mayor', 'judge', 'professor', 'master', 'mistress',
    'keeper', 'guard', 'servant', 'maid', 'butler', 'chef', 'cook', 'guest', 'stranger',
    'invited', 'ally', 'hero', 'villain', 'character', 'starter', 'main', 'about', 'their',
    'there', 'where', 'which', 'would', 'should', 'could', 'before', 'after', 'under',
    'through', 'between', 'while', 'never', 'always', 'still', 'story', 'scene', 'night',
]);
const STOPWORDS = new Set([
    'a', 'an', 'the', 'and', 'or', 'but', 'for', 'nor', 'so', 'yet', 'at', 'by', 'in', 'of',
    'on', 'to', 'up', 'as', 'is', 'am', 'are', 'was', 'were', 'be', 'been', 'being', 'has',
    'have', 'had', 'do', 'does', 'did', 'that', 'this', 'these', 'those', 'with', 'from',
    'into', 'onto', 'over', 'her', 'his', 'its', 'she', 'he', 'it', 'they', 'them', 'who',
    'whom', 'not', 'no', 'if', 'then', 'than', 'when', 'very', 'just', 'only',
]);

const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordsOf = text => flatWords(text).match(/[a-z0-9]+/g) ?? [];

/** Public setup view for a sealed build: keeps public choices and opaque references, clears hidden cast details. */
export function publicSetup(setup) {
    const shown = clone(setup);
    if (shown?.castSelection && typeof shown.castSelection === 'object') {
        delete shown.castSelection.people;
    }
    if (shown && Object.hasOwn(shown, 'castFit')) shown.castFit = {};
    if (shown && Object.hasOwn(shown, 'invited')) shown.invited = [];
    if (shown?.chatroom && typeof shown.chatroom === 'object' && Object.hasOwn(shown.chatroom, 'extraCards')) {
        shown.chatroom.extraCards = [];
    }
    return shown;
}

/** Merges public setup edits onto a sealed build without losing server-side hidden cast details. */
export function mergeSealedSetup(currentSetup, incomingSetup) {
    if (!incomingSetup || typeof incomingSetup !== 'object' || Array.isArray(incomingSetup)) return incomingSetup;
    const next = clone(incomingSetup);
    const current = currentSetup && typeof currentSetup === 'object' ? currentSetup : {};
    if (Object.hasOwn(current, 'castFit')) next.castFit = clone(current.castFit);
    if (Object.hasOwn(current, 'invited')) next.invited = clone(current.invited);
    if (next.castSelection && typeof next.castSelection === 'object'
        && current.castSelection && typeof current.castSelection === 'object'
        && next.castSelection.id === current.castSelection.id
        && Object.hasOwn(current.castSelection, 'people')) {
        next.castSelection.people = clone(current.castSelection.people);
    }
    if (next.chatroom && typeof next.chatroom === 'object'
        && current.chatroom && typeof current.chatroom === 'object'
        && Object.hasOwn(current.chatroom, 'extraCards')) {
        next.chatroom.extraCards = clone(current.chatroom.extraCards);
    }
    return next;
}

function publicContextOf(build, extra = {}) {
    const premise = build?.parts?.premise?.value ?? {};
    const parts = [
        build?.title,
        build?.brief?.text,
        premise.title,
        premise.pitch,
        premise.genre,
        premise.length,
        extra?.persona?.name,
        build?.setup?.gm,
    ].filter(value => typeof value === 'string' && value.trim());
    const norm = flatWords(parts.join(' '));
    return { norm, words: new Set(wordsOf(norm)) };
}

/**
 * Collects matchers for every secret belonging to a sealed build: hidden cast
 * names, card filenames, fit notes, relationship quotes, private card text and
 * spoiler details from hidden parts.
 */
export function sealedSecrets(build, extra = {}) {
    const pub = publicContextOf(build, extra);
    const exactWords = new Set();
    const substrings = new Set();
    const hasPublicWord = word => pub.words.has(word);
    const hasPublicText = text => Boolean(text && pub.norm.includes(text));

    const addIdentity = (raw) => {
        if (typeof raw !== 'string') return;
        const norm = flatWords(raw);
        if (norm.length < 3 || hasPublicText(norm)) return;
        exactWords.add(norm);
        const tokens = raw.split(/[\s,;:()[\]"'/-]+/).map(part => part.trim()).filter(Boolean);
        for (const token of tokens) {
            const lower = token.toLowerCase();
            if (lower.length < 4 || GENERIC_WORDS.has(lower) || STOPWORDS.has(lower) || hasPublicWord(lower)) continue;
            if (/^[a-z0-9]+$/i.test(token)) exactWords.add(lower);
        }
    };

    const addFileKey = (raw) => {
        if (typeof raw !== 'string') return;
        const norm = flatWords(raw);
        if (norm.length < 3 || hasPublicText(norm)) return;
        substrings.add(norm);
        const base = norm.replace(/^.*[\\/]/, '');
        if (base.length >= 4 && !hasPublicText(base)) substrings.add(base);
        const stem = base.replace(/\.[a-z0-9]{1,8}$/i, '');
        if (stem.length >= 4 && !GENERIC_WORDS.has(stem) && !STOPWORDS.has(stem) && !hasPublicText(stem)) {
            if (/[-_0-9]/.test(stem)) substrings.add(stem);
            else exactWords.add(stem);
        }
    };

    const addPhrase = (raw) => {
        if (typeof raw !== 'string') return;
        const text = raw.trim();
        if (text.length < 4) return;
        for (const match of text.matchAll(/\b[a-z0-9]+(?:[-_][a-z0-9]+)+\b/gi)) {
            const token = match[0].toLowerCase();
            if (token.length >= 4 && !hasPublicText(token)) substrings.add(token);
        }
        for (const match of text.matchAll(/\b[A-Z]{3,}[A-Z0-9_-]{1,}\b/g)) {
            const token = match[0].toLowerCase();
            if (token.length >= 4 && !GENERIC_WORDS.has(token) && !hasPublicText(token)) substrings.add(token);
        }
        for (const match of text.matchAll(/\b[\w.-]+\.(?:png|jpe?g|webp|json|txt|md)\b/gi)) {
            addFileKey(match[0]);
        }
        const clauses = text.split(/[.!?;:\n]+/).map(flatWords).filter(Boolean);
        for (const clause of clauses) {
            if (clause.length >= 8 && !hasPublicText(clause)) substrings.add(clause);
            const words = wordsOf(clause);
            if (words.length >= 4) {
                for (let i = 0; i <= words.length - 4; i++) {
                    const slice = words.slice(i, i + 4);
                    const content = slice.filter(w => w.length >= 4 && !STOPWORDS.has(w));
                    if (content.length < 2) continue;
                    const shingle = slice.join(' ');
                    if (shingle.length >= 16 && !hasPublicText(shingle)) substrings.add(shingle);
                }
            }
        }
    };

    const walk = (value, keyHint = '', seen = new Set()) => {
        if (value == null) return;
        if (typeof value === 'string') {
            if (SKIP_VALUE_KEYS.has(keyHint)) return;
            if (FILE_KEYS.has(keyHint)) {
                addFileKey(value);
                return;
            }
            if (IDENTITY_KEYS.has(keyHint)) {
                addIdentity(value);
                return;
            }
            addPhrase(value);
            return;
        }
        if (typeof value !== 'object' || seen.has(value)) return;
        seen.add(value);
        if (Array.isArray(value)) {
            for (const item of value) walk(item, keyHint, seen);
            return;
        }
        for (const [k, v] of Object.entries(value)) {
            walk(v, k, seen);
        }
    };

    const setup = build?.setup ?? {};
    for (const person of setup.castSelection?.people ?? []) {
        addIdentity(person?.name);
        addFileKey(person?.key);
        addFileKey(person?.avatar);
        addFileKey(person?.cardHash);
    }
    for (const [key, note] of Object.entries(setup.castFit ?? {})) {
        addFileKey(key);
        addPhrase(note);
    }
    for (const person of setup.invited ?? []) {
        addIdentity(person?.name);
        addFileKey(person?.fingerprint);
        addPhrase(person?.fit);
    }
    for (const card of setup.chatroom?.extraCards ?? []) {
        addFileKey(card?.key);
        addIdentity(card?.name);
        addFileKey(card?.cardHash);
    }
    for (const check of build?.interview?.characterChecks ?? []) {
        addFileKey(check?.subject?.key);
        addFileKey(check?.subject?.cardHash);
        addPhrase(check?.asWritten);
        addPhrase(check?.proposed);
    }
    for (const [partId, part] of Object.entries(build?.parts ?? {})) {
        const value = part?.value;
        if (!value || typeof value !== 'object') continue;
        if (partId === 'premise') {
            for (const [k, v] of Object.entries(value)) {
                if (!PUBLIC_PREMISE_KEYS.has(k)) walk(v, k);
            }
        } else {
            walk(value, partId);
        }
    }
    for (const item of extra.selection?.items ?? []) {
        addIdentity(item?.name);
        addFileKey(item?.key);
        addFileKey(item?.avatar);
        addFileKey(item?.cardHash);
    }
    for (const card of extra.cards ?? []) {
        addIdentity(card?.name);
        addFileKey(card?.key);
        addFileKey(card?.avatar);
        addFileKey(card?.cardHash);
        addPhrase(card?.fit);
        addPhrase(card?.text);
        addPhrase(card?.description);
        addPhrase(card?.personality);
        addPhrase(card?.voiceSample);
        if (card?.card) walk(card.card, 'card');
    }
    if (extra.gm && typeof extra.gm === 'object') {
        addFileKey(extra.gm.key);
        addFileKey(extra.gm.file);
        addPhrase(extra.gm.text);
        if (extra.gm.card) walk(extra.gm.card, 'card');
        if (extra.gm.source) walk(extra.gm.source, 'card');
        if (extra.gm.pack) walk(extra.gm.pack, 'gm');
    }

    const wordRegexes = [...exactWords].map(word => new RegExp(`(?<![a-z0-9])${escapeRegExp(word)}(?![a-z0-9])`, 'i'));
    return { substrings: [...substrings], wordRegexes };
}

/** True when `text` exposes any secret marker collected for a sealed build. */
export function hasSealedSecret(text, secrets) {
    if (typeof text !== 'string' || !text.trim() || !secrets) return false;
    const norm = flatWords(text);
    if (!norm) return false;
    for (const needle of secrets.substrings) {
        if (norm.includes(needle)) return true;
    }
    for (const regex of secrets.wordRegexes) {
        if (regex.test(norm)) return true;
    }
    return false;
}

/** Filters generated questions/suggestions before landing them onto a sealed build. */
export function filterSealedQuestions(questions, secrets) {
    if (!Array.isArray(questions) || !questions.length) return [];
    const kept = [];
    for (const question of questions) {
        if (!question || hasSealedSecret(question.plain, secrets)) continue;
        const suggestions = Array.isArray(question.suggestions)
            ? question.suggestions.filter(item => !hasSealedSecret(item, secrets))
            : [];
        kept.push({ ...question, suggestions });
    }
    return kept;
}

/** Public interview view for a sealed build: hides characterChecks and filters any round text leaking secrets. */
export function publicInterview(interview, secrets) {
    const rawRounds = Array.isArray(interview?.rounds) ? interview.rounds : [];
    if (!rawRounds.length) return { rounds: [], characterChecks: [] };
    const rounds = [];
    for (const round of rawRounds) {
        const hadQuestions = Array.isArray(round.questions) && round.questions.length > 0;
        const greeting = hasSealedSecret(round.greeting, secrets) ? '' : (round.greeting ?? '');
        const questions = [];
        for (const q of round.questions ?? []) {
            if (hasSealedSecret(q?.plain, secrets)) continue;
            const suggestions = Array.isArray(q.suggestions)
                ? q.suggestions.filter(item => !hasSealedSecret(item, secrets))
                : [];
            const voiced = q.voiced && hasSealedSecret(q.voiced, secrets) ? null : (q.voiced ?? null);
            questions.push({ ...clone(q), suggestions, voiced });
        }
        if (hadQuestions && !questions.length && !greeting) continue;
        rounds.push({ ...clone(round), greeting, questions });
    }
    return { rounds, characterChecks: [] };
}

/** Public-only material for sealed `build-questions`: brief, clean public answers, and persona only. */
export function sealedMaterial(material, build, secrets) {
    const cleanRounds = publicInterview(build?.interview, secrets).rounds;
    const answers = cleanRounds.flatMap(round => round.questions.map(q => ({
        plain: q.plain,
        answer: q.answer,
        skipped: q.skipped,
    })));
    const brief = clone(material.brief);
    if (brief?.kamige) delete brief.kamige.bonded;
    return {
        brief,
        answers,
        persona: material.persona ?? null,
        gm: null,
        cards: [],
        castFit: {},
        invited: [],
        lore: [],
        checks: [],
        kamige: material.kamige
            ? {
                focus: material.kamige.focus,
                bonds: material.kamige.bonds,
                meters: Array.isArray(material.kamige.meters) ? material.kamige.meters : [],
                loops: material.kamige.loops,
            }
            : null,
    };
}
