/**
 * Pure helpers for Story Mode. Nothing in here touches the host or the DOM,
 * so every function is exercised by test/core.test.js.
 */
import { DEFAULT_PAPER_SETTINGS, normalizePaperSettings } from './papers.js';
import { normalizeRoleBindings } from './routing.js';
import { STORY_DIRECTION_KEY, STORY_RULES_KEY } from '../../../../story-prompt-keys.js';

export const SETTINGS_KEY = 'Neconyan-Story-Mode';
/** chat_metadata key: { enabled, paper?, outline?, beats? } (outline and beats hold headings and notes, never prose) */
export const CHAT_KEY = 'story_mode';
/** message.extra key: { cuts: number[], revision: string } */
export const EXTRA_KEY = 'story_mode';
/** character.data.extensions key: { default, instruction } */
export const CARD_KEY = 'story_mode';
export const PROMPT_RULES_KEY = STORY_RULES_KEY;
export const PROMPT_DIRECTION_KEY = STORY_DIRECTION_KEY;
export const BODY_CLASS = 'sbstory';

export const DEFAULT_RULES = '[Story Mode: you and {{user}} are co-writing one continuous manuscript. '
    + 'Every message so far, including {{user}}\'s, is consecutive text of the same story, not dialogue between you. '
    + 'Continue from exactly where the last text stops - mid-sentence if it stops mid-sentence - without repeating or rephrasing earlier text, '
    + 'and with no speaker labels, headings, or commentary. Keep the same tense, person, and style. '
    + 'Write {{length}} and stop there, even mid-scene: do not wrap up, resolve, or hand the turn back.]';

/** The 0.1.0 defaults, so an untouched install picks up the new ones instead of keeping a copy. */
const LEGACY_RULES = '[Story Mode: you and {{user}} are co-writing one continuous manuscript. '
    + 'Every message so far, including {{user}}\'s, is consecutive text of the same story, not dialogue between you. '
    + 'Continue from exactly where the last text stops - mid-sentence if it stops mid-sentence - without repeating or rephrasing earlier text, '
    + 'and with no speaker labels, headings, or commentary. Keep the same tense, person, and style. '
    + 'Write {{length}}, then stop at a natural beat.]';
const LEGACY_LENGTH_HINT = 'two to four paragraphs';

/** Settings as stored under extensionSettings; every key is always present after normalisation. */
export const DEFAULT_SETTINGS = Object.freeze({
    defaultOn: false,
    /** Optional shade on the model's text. Off: the text sits on the theme's own chat background. */
    shading: false,
    serif: false,
    rules: DEFAULT_RULES,
    lengthHint: 'about a paragraph',
    /** Hard cap on a continuation's reply, like NovelAI's output length; 0 = the preset's response length. */
    maxTokens: 160,
    transformsUseFullContext: false,
    /** When on, only the In-Chat Agents listed in allowedAgents run while Story Mode is on. */
    agentGate: false,
    allowedAgents: Object.freeze([]),
    ...DEFAULT_PAPER_SETTINGS,
    /** Manuscript text size in px; 0 follows the app's own message text size. */
    fontSize: 0,
    zen: false,
    /** Saved-connection routing per request role (see routing.js). Empty means every request follows the active connection. */
    roleBindings: Object.freeze({}),
    /** Underline lorebook and memory entity names inside the prose. */
    entityHighlight: true,
    /** Keep the old text as a variation before a large hand edit replaces it. */
    autoSnapshotEdits: true,
});

function nonEmptyText(value, fallback) {
    return typeof value === 'string' && value.trim() ? value : fallback;
}

/** The Font Size range in the typography popover; 0 means 'follow the app'. */
export const FONT_SIZE_BOUNDS = Object.freeze({ min: 12, max: 28, step: 1 });

export function normalizeFontSize(value) {
    const number = Number(value);
    if (!Number.isFinite(number) || number <= 0) return 0;
    return Math.round(Math.min(FONT_SIZE_BOUNDS.max, Math.max(FONT_SIZE_BOUNDS.min, number)));
}

function tokenCap(value, fallback) {
    if (value === '' || value === null || value === undefined) {
        return fallback;
    }
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? Math.round(number) : fallback;
}

export function normalizeSettings(raw) {
    const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const { font, ...paper } = normalizePaperSettings(source);
    return {
        defaultOn: source.defaultOn === true,
        shading: source.shading === true,
        // The serif switch follows the chosen font, so the old checkbox and the font list agree.
        serif: font === 'book-serif' || font === 'editorial-serif',
        font,
        ...paper,
        fontSize: normalizeFontSize(source.fontSize),
        zen: source.zen === true,
        rules: nonEmptyText(source.rules === LEGACY_RULES ? '' : source.rules, DEFAULT_SETTINGS.rules),
        lengthHint: nonEmptyText(source.lengthHint === LEGACY_LENGTH_HINT ? '' : source.lengthHint, DEFAULT_SETTINGS.lengthHint),
        maxTokens: tokenCap(source.maxTokens, DEFAULT_SETTINGS.maxTokens),
        transformsUseFullContext: source.transformsUseFullContext === true,
        agentGate: source.agentGate === true,
        allowedAgents: Array.isArray(source.allowedAgents) ? [...new Set(source.allowedAgents.filter((id) => typeof id === 'string' && id))] : [],
        roleBindings: normalizeRoleBindings(source.roleBindings),
        entityHighlight: source.entityHighlight !== false,
        autoSnapshotEdits: source.autoSnapshotEdits !== false,
    };
}

/** Chat flag beats the card default, which beats the global default. */
export function resolveEnabled({ chatFlag, cardDefault, globalDefault } = {}) {
    if (typeof chatFlag === 'boolean') {
        return chatFlag;
    }
    if (typeof cardDefault === 'boolean') {
        return cardDefault;
    }
    return globalDefault === true;
}

const TERMINAL = /[.!?…]$/u;
const TRAILING_DECOR = /[\s*_~`"'”’»)\]}]+$/u;

/** True when the text stops without finishing its sentence, so the next block reads as the same paragraph. */
export function endsMidSentence(text) {
    const raw = String(text ?? '');
    if (!raw.trim()) {
        return false;
    }
    if (/\n\s*$/u.test(raw)) {
        return false;
    }
    const stripped = raw.replace(TRAILING_DECOR, '');
    if (!stripped) {
        return false;
    }
    return !TERMINAL.test(stripped);
}

/** Compact full-text revision used to ensure a saved cut still belongs to the current text. */
export function textRevision(text) {
    const value = String(text ?? '');
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    for (let i = 0; i < value.length; i++) {
        const char = value.charCodeAt(i);
        h1 = Math.imul(h1 ^ char, 2654435761);
        h2 = Math.imul(h2 ^ char, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return `${value.length}:${4294967296 * (2097151 & h2) + (h1 >>> 0)}`;
}

export function getCuts(message) {
    const state = message?.extra?.[EXTRA_KEY];
    const cuts = state?.cuts;
    const text = String(message?.mes ?? '');
    if (!Array.isArray(cuts) || state.revision !== textRevision(text)) {
        return [];
    }
    let previous = -1;
    for (const cut of cuts) {
        if (!Number.isInteger(cut) || cut < 0 || cut > text.length || cut <= previous) {
            return [];
        }
        previous = cut;
    }
    return [...cuts];
}

/**
 * Moves a block's cut offsets past a text edit at [start, end).
 * Returns null when a cut sits inside the edited range, so the caller drops the cuts instead of guessing.
 */
export function adjustCuts(cuts, start, end, replacementLength) {
    const list = Array.isArray(cuts) ? cuts : [];
    if (list.length === 0) {
        return [];
    }
    const delta = replacementLength - (end - start);
    if (list.some((cut) => cut > start && cut < end)) {
        return null;
    }
    return list.map((cut) => (cut >= end ? cut + delta : cut));
}

/** Who wrote a block: the model, the user, or the user with the model's continuation appended. */
export function classifyBlock(message) {
    const cuts = getCuts(message);
    if (!message?.is_user) {
        return { origin: 'model', cut: null, cuts };
    }
    if (cuts.length > 0) {
        return { origin: 'mixed', cut: cuts[0], cuts };
    }
    return { origin: 'user', cut: null, cuts };
}

/** Undo/Retry apply to a block with a recorded continuation, or a plain model block; a stale-cut block is left alone. */
export function canRevertBlock(message) {
    if (!message) {
        return false;
    }
    if (getCuts(message).length > 0) {
        return true;
    }
    const state = message.extra?.[EXTRA_KEY];
    const stamped = state && (Object.hasOwn(state, 'cuts') || Object.hasOwn(state, 'revision'));
    return !stamped && !message.is_user && !message.is_system;
}

/**
 * Prose that Mewmory compacted (or Story Mode hid) out of the prompt. The host
 * marks it as a system message, but it is still part of the manuscript, so the
 * reader, word counts and outline keep showing it.
 */
export function isCompactedProse(message) {
    return Boolean(message && message.is_system && !message.extra?.isSmallSys
        && (message.extra?.mewmoryKeepHidden || message.extra?.[EXTRA_KEY]?.compacted));
}

/** A block that belongs to the manuscript: visible prose or compacted prose. */
export function isManuscriptBlock(message) {
    return Boolean(message) && (!message.is_system || isCompactedProse(message));
}

/** Indices of blocks whose previous visible block stopped mid-sentence. */
export function computeJoins(chat) {
    const joins = new Set();
    if (!Array.isArray(chat)) {
        return joins;
    }
    let previous = null;
    for (let i = 0; i < chat.length; i++) {
        const message = chat[i];
        if (!isManuscriptBlock(message)) {
            continue;
        }
        if (previous && endsMidSentence(previous.mes)) {
            joins.add(i);
        }
        previous = message;
    }
    return joins;
}

/** The chat as one piece of prose: hidden blocks skipped, no speaker names, a mid-sentence block runs straight into the next. */
export function buildManuscript(chat) {
    if (!Array.isArray(chat)) {
        return '';
    }
    let out = '';
    let previous = null;
    for (const message of chat) {
        if (!isManuscriptBlock(message)) {
            continue;
        }
        const text = String(message.mes ?? '').trim();
        if (!text) {
            continue;
        }
        if (previous !== null) {
            out += endsMidSentence(previous) ? ' ' : '\n\n';
        }
        out += text;
        previous = message.mes;
    }
    return out;
}

/**
 * Where each block's trimmed text sits inside `buildManuscript(chat)`:
 * `{ index, start, end, offset }`, with `offset` the block's leading whitespace.
 */
export function manuscriptSegments(chat) {
    const segments = [];
    if (!Array.isArray(chat)) {
        return segments;
    }
    let length = 0;
    let previous = null;
    chat.forEach((message, index) => {
        if (!isManuscriptBlock(message)) {
            return;
        }
        const raw = String(message.mes ?? '');
        const text = raw.trim();
        if (!text) {
            return;
        }
        if (previous !== null) {
            length += endsMidSentence(previous) ? 1 : 2;
        }
        segments.push({ index, start: length, end: length + text.length, offset: raw.length - raw.trimStart().length });
        length += text.length;
        previous = message.mes;
    });
    return segments;
}

/**
 * Turns revisions written against the continuous manuscript into edits of the
 * blocks that hold the text, in the order they apply. Matching follows the
 * Scratchpad's Story Studio rules: a `find` must occur exactly once, and an
 * append lands on a new line after the last block. A change that would cross
 * from one block into the next is refused rather than guessed.
 * Returns `{ edits: [{ index, from, to, text, removed }], results, text }`.
 */
export function planManuscriptRevisions(chat, revisions) {
    const working = Array.isArray(chat)
        ? chat.map((message) => (message && typeof message === 'object' ? { is_system: message.is_system, extra: message.extra, mes: String(message.mes ?? '') } : null))
        : [];
    const edits = [];
    const results = [];
    (Array.isArray(revisions) ? revisions : []).forEach((revision, position) => {
        const index = Number.isInteger(revision?.index) ? revision.index : position;
        const fail = (error, extra = {}) => results.push({ index, applied: false, error, ...extra });
        const segments = manuscriptSegments(working);
        let edit;
        if (revision?.action === 'append') {
            const addition = String(revision.replace ?? '');
            const last = segments.at(-1);
            if (!addition.trim()) return fail('The revision has no text to add.');
            if (!last) return fail('There is no passage to add to yet.');
            const from = last.offset + (last.end - last.start);
            edit = { index: last.index, from, to: from, text: `\n${addition}` };
        } else {
            const prose = buildManuscript(working);
            const raw = String(revision?.find ?? '');
            const find = prose.includes(raw) ? raw : raw.trim();
            const matches = find ? prose.split(find).length - 1 : 0;
            if (matches !== 1) {
                return fail(matches ? 'The passage appears more than once in the manuscript.' : 'The passage is no longer in the manuscript.', { matches });
            }
            const start = prose.indexOf(find);
            const segment = segments.find((item) => item.start <= start && start + find.length <= item.end);
            if (!segment) return fail('The passage runs across two blocks, so it cannot be replaced in one piece.');
            const from = segment.offset + (start - segment.start);
            edit = { index: segment.index, from, to: from + find.length, text: String(revision.replace ?? '') };
        }
        const block = working[edit.index];
        edit.removed = block.mes.slice(edit.from, edit.to);
        block.mes = `${block.mes.slice(0, edit.from)}${edit.text}${block.mes.slice(edit.to)}`;
        edits.push(edit);
        results.push({ index, applied: true });
    });
    return { edits, results, text: buildManuscript(working) };
}

const segmentedLocales = new Set(['zh-cn', 'zh-tw', 'ja-jp', 'th-th']);
const wordSegmenters = new Map();

export function countWords(text, locale) {
    if (segmentedLocales.has(locale)) {
        try {
            let segmenter = wordSegmenters.get(locale);
            if (!segmenter && Intl.Segmenter.supportedLocalesOf([locale]).length) {
                segmenter = new Intl.Segmenter(locale, { granularity: 'word' });
                if (segmenter.resolvedOptions().locale.split('-')[0] !== locale.split('-')[0]) segmenter = null;
                if (segmenter) wordSegmenters.set(locale, segmenter);
            }
            if (segmenter) {
                let count = 0;
                for (const segment of segmenter.segment(String(text ?? ''))) {
                    if (segment.isWordLike) count++;
                }
                return count;
            }
        } catch {
            // Limited ICU builds can lack dictionary data for the selected language.
        }
    }
    // Without word boundaries, an unspaced passage counts as a single token.
    return (String(text ?? '').match(/\S*[\p{L}\p{N}]\S*/gu) ?? []).length;
}

const messageWordCounts = new WeakMap();

export function manuscriptWordCount(chat, locale) {
    let words = 0;
    for (const message of Array.isArray(chat) ? chat : []) {
        if (!isManuscriptBlock(message)) continue;
        const text = message.mes;
        let cached = messageWordCounts.get(message);
        if (!cached || cached.text !== text || cached.locale !== locale) {
            cached = { text, locale, count: countWords(text, locale) };
            messageWordCounts.set(message, cached);
        }
        words += cached.count;
    }
    return words;
}

export function buildRules(template, { lengthHint } = {}) {
    const text = nonEmptyText(template, DEFAULT_RULES);
    return text.replace(/\{\{length\}\}/giu, nonEmptyText(lengthHint, DEFAULT_SETTINGS.lengthHint)).trim();
}

/** Macro braces are neutralised so a direction never expands as a macro. */
export function escapeMacros(text) {
    return String(text ?? '').replace(/\{\{/g, '{ {').replace(/\}\}/g, '} }');
}

export function buildDirection(text) {
    const clean = escapeMacros(text).replace(/\s+/gu, ' ').trim();
    return clean ? `[Direction for the next passage only: ${clean}]` : '';
}

function paragraphs(text) {
    return String(text ?? '').split(/\n\s*\n/u).map((p) => p.trim()).filter(Boolean);
}

/** The selection plus up to `count` paragraphs either side, for cheap local-context rewrites. */
export function contextWindow(value, start, end, count = 2) {
    const source = String(value ?? '');
    const from = Math.max(0, Math.min(Number(start) || 0, Number(end) || 0));
    const to = Math.min(source.length, Math.max(Number(start) || 0, Number(end) || 0));
    return {
        before: paragraphs(source.slice(0, from)).slice(-count).join('\n\n'),
        selection: source.slice(from, to),
        after: paragraphs(source.slice(to)).slice(0, count).join('\n\n'),
    };
}

export const TRANSFORMS = Object.freeze({
    rewrite: 'Rewrite the passage for clarity and flow while keeping its meaning, voice, tense and point of view.',
    expand: 'Expand the passage with more concrete detail while keeping its intent, continuity and point of view.',
    compress: 'Compress the passage to a tighter version while keeping its essential meaning and continuity.',
    rephrase: 'Rephrase the passage with different wording while keeping its meaning, tone and point of view.',
    show: 'Rewrite the passage as scene: replace told statements with concrete action, sensation and detail a reader can see and hear.',
    dialogue: 'Polish the dialogue in the passage: keep what is said and who says it, make the lines sound spoken, and tighten the tags.',
    tone: 'Shift the tone of the passage while keeping its events, characters and point of view.',
    sensory: 'Enrich the passage with sensory detail: sound, smell, touch, taste and light, grounded in what the point-of-view character would notice. Keep its events and pacing.',
    pov: 'Retell the passage from a different point of view while keeping its events, dialogue and order.',
    thoughts: 'Add the point-of-view character\'s inner thoughts to the passage, woven between the existing lines, while keeping its events and voice.',
    emotion: 'Bring out more emotion in the passage through reactions, body language and inner response, while keeping its events and restraint where it serves the scene.',
    todialogue: 'Convert the narrated exchange in the passage into spoken dialogue between the characters, keeping what is communicated and who says it.',
    grammar: 'Fix grammar, spelling and punctuation in the passage. Change nothing else: keep the wording, voice and style.',
    active: 'Rewrite passive constructions in the passage in the active voice, keeping its meaning, tense and style.',
    words: 'Replace repeated, flat or overused words in the passage with fresher, more precise ones while keeping its meaning and voice.',
    transitions: 'Smooth the transitions in the passage so each sentence and paragraph leads into the next, keeping its content and voice.',
    llmisms: 'Remove machine-sounding habits from the passage: stock phrases, hedging, purple filler, tidy summaries and repeated sentence rhythms. Keep its events, meaning and voice.',
    refine: 'Revise the whole passage while keeping its events, voice, tense and point of view.',
});

/** Quick tones offered with the Tone Shift action. */
export const TONES = Object.freeze(['Tense', 'Tender', 'Melancholic', 'Wry', 'Vivid']);

/** Viewpoints offered with the POV Shift action. */
export const POV_OPTIONS = Object.freeze(['First person', 'Close third', 'Omniscient', 'Character perspective']);

export const TRANSFORM_SYSTEM = 'You are a line editor working inside a manuscript. Change only the passage you are given; '
    + 'the text around it is context and must not be repeated. Reply with the replacement passage only: no preamble, no quotes, no notes.';

export function estimateTokens(text) {
    return Math.ceil(String(text ?? '').length / 3.5);
}

/**
 * Normalizes reasoning entries from a message or story extra.
 * Returns an array of { cut, text, duration }.
 */
export function extractReasonings(message, extraKey = EXTRA_KEY) {
    if (!message || typeof message !== 'object') {
        return [];
    }
    const list = message.extra?.[extraKey]?.reasonings;
    if (Array.isArray(list) && list.length > 0) {
        return list.map((item, index) => ({
            cut: typeof item?.cut === 'number' ? item.cut : index,
            text: String(item?.text ?? '').trim(),
            duration: typeof item?.duration === 'number' ? item.duration : (Number(item?.duration) || null),
        })).filter(r => r.text.length > 0);
    }
    if (typeof message.extra?.reasoning === 'string' && message.extra.reasoning.trim()) {
        return [{
            cut: 0,
            text: message.extra.reasoning.trim(),
            duration: typeof message.extra.reasoning_duration === 'number' ? message.extra.reasoning_duration : (Number(message.extra.reasoning_duration) || null),
        }];
    }
    return [];
}

export function clampTokens(value, min = 64, max = 1024) {
    const number = Number.isFinite(value) ? Math.round(value) : min;
    return Math.min(max, Math.max(min, number));
}

export function formatDuration(milliseconds) {
    const s = Math.max(0, Math.round((Number(milliseconds) || 0) / 1000));
    if (s < 60) {
        return `${s}s`;
    }
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return rem > 0 ? `${m}m ${rem}s` : `${m}m`;
}

/**
 * Builds the prompt for one selection transform.
 * `tone` names the target tone for the `tone` kind; `instruction` is the writer's own guidance for `custom`.
 */
export function buildTransformPrompt(kind, { before = '', selection = '', after = '', instruction = '', tone = '' } = {}) {
    const note = String(instruction ?? '').trim();
    let guidance = kind === 'custom'
        ? (note || 'Improve the passage.')
        : (TRANSFORMS[kind] ?? TRANSFORMS.rewrite);
    const wantedTone = String(tone ?? '').trim();
    if (kind === 'tone' && wantedTone) {
        guidance = `${TRANSFORMS.tone} Target tone: ${wantedTone}.`;
    }
    if (kind === 'pov' && wantedTone) {
        guidance = wantedTone === 'Character perspective' && note
            ? `${TRANSFORMS.pov} Target point of view: close to ${note}.`
            : `${TRANSFORMS.pov} Target point of view: ${wantedTone.toLowerCase()}.`;
    }
    if (kind === 'refine' && note) {
        guidance = `${TRANSFORMS.refine} ${note}`;
    }
    const parts = [guidance];
    if (before) {
        parts.push(`Text before the passage:\n${before}`);
    }
    parts.push(`Passage to change:\n${selection}`);
    if (after) {
        parts.push(`Text after the passage:\n${after}`);
    }
    parts.push('Replacement passage:');
    const factor = kind === 'expand' ? 3 : kind === 'compress' ? 1.25 : 2;
    return {
        systemPrompt: TRANSFORM_SYSTEM,
        prompt: parts.join('\n\n'),
        // A whole passage can run long; give it room so the rewrite is not cut off mid-scene.
        responseLength: clampTokens(estimateTokens(selection) * factor, 64, kind === 'refine' ? 2048 : 1024),
    };
}

/** Strips fences, a stray label, and quotes the model wrapped around the passage (unless the passage itself was quoted). */
export function cleanTransformResult(text, selection = '') {
    let out = String(text ?? '').trim();
    out = out.replace(/^```[a-z]*\s*\n?/iu, '').replace(/\n?```\s*$/u, '').trim();
    out = out.replace(/^replacement passage:\s*/iu, '').trim();
    const selectionQuoted = /^["“]/u.test(String(selection ?? '').trim());
    if (!selectionQuoted && out.length > 1) {
        if ((out.startsWith('"') && out.endsWith('"')) || (out.startsWith('“') && out.endsWith('”'))) {
            out = out.slice(1, -1).trim();
        }
    }
    return out;
}

/** `/meownuscript on|off|toggle` → true/false; null for junk. */
export function parseStoryArg(arg, current) {
    const value = String(arg ?? '').trim().toLowerCase();
    if (!value || value === 'toggle') {
        return !current;
    }
    if (['on', 'true', '1', 'yes', 'enable'].includes(value)) {
        return true;
    }
    if (['off', 'false', '0', 'no', 'disable'].includes(value)) {
        return false;
    }
    return null;
}

/** The title the writer gave this chat's story, or ''. */
export function savedStoryTitle(context) {
    return String(context?.chatMetadata?.[CHAT_KEY]?.title ?? '').replace(/\s+/gu, ' ').trim();
}
