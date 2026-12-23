/**
 * Story Wizard: a conversational story setup, after Errata's guided start.
 *
 * The wizard asks one question at a time and fills a five-item checklist (Title, Premise & Genre,
 * Tone & Rules, Main Characters, Opening Outline & Beats). Any item can be typed by hand, or drafted
 * and refined by the model through the Prewriter role. A preview lists every write before Commit,
 * and Commit only ever adds or merges:
 *
 *   - the title goes to `chat_metadata.story_mode.title`;
 *   - premise, genre and tone become a `[Story setup]` section merged into the Story Rules (the
 *     card's own rules when a character is open, the general rules only after a confirmation);
 *   - characters join the Cast, each with a World Info entry in the chat lorebook (made on demand, as the Codex
 *     does), or extend an entry of the same name there; entries are never deleted;
 *   - Chapter 1 and its first scene become outline headings and the first beat a pending beat;
 *   - optionally, an opening passage becomes the next manuscript block.
 *
 * Progress is a bounded draft in `chat_metadata.story_mode.wizard`, like the Prewriter's brief, so it
 * follows the chat across reloads and devices and goes away with the chat.
 */
import * as api from './api.js';
import { button, h } from './dom.js';
import { CHAT_KEY, isManuscriptBlock } from './core.js';
import { addEntry, newEntryId, normalizeOutline } from './binder.js';
import { addBeat, normalizeBeats } from './beats.js';
import { CAST_LIMITS, CAST_MARK, clipBytes, isOffName, normaliseCast, sameName, withoutOffPeople } from './cast-model.js';
import { newEntryDraft } from './codex-model.js';
import { storyExcerpt } from './prompt-blocks.js';
import { ROLE_CONTINUATION, ROLE_PREWRITER, ROLE_WORKSHOP, resolveRoleRoute } from './routing.js';

export const WIZARD_FIELDS = Object.freeze(['title', 'premise', 'tone', 'characters', 'outline']);

export const FIELD_LABELS = Object.freeze({
    title: 'Title',
    premise: 'Premise & Genre',
    tone: 'Tone & Rules',
    characters: 'Main Characters (Cast)',
    outline: 'Opening Outline & Beats',
});

export const WIZARD_LIMITS = Object.freeze({
    title: 120,
    text: 1500,
    answer: 1500,
    characters: 8,
    name: 80,
    keys: 6,
    key: 60,
    description: 1200,
    chapters: 12,
    scenes: 8,
    scene: 200,
    beats: 6,
    beat: 600,
    opening: 4000,
    log: 24,
    logText: 600,
    draftBytes: 32 * 1024,
});

/** Where the merged setup sits inside the Story Rules; a later Commit replaces only this section. */
export const RULES_SECTION_START = '[Story setup]';
export const RULES_SECTION_END = '[/Story setup]';

const QUESTIONS = Object.freeze({
    title: Object.freeze({
        question: 'What is your story called? A working title is fine.',
        hint: 'Not sure yet? Skip it, or press Suggest one and the wizard drafts a title from your other answers.',
        placeholder: 'The Salt Road',
    }),
    premise: Object.freeze({
        question: 'What is the story about, and what genre is it?',
        hint: 'A sentence or two is enough: who wants what, and what stands in the way.',
        placeholder: 'Fantasy adventure. A smuggler owes the wrong people and takes one last job across the salt flats.',
    }),
    tone: Object.freeze({
        question: 'How should it feel? Tell me the tone, the point of view and tense, and any rules the writing should keep.',
        hint: 'For example: wry and tense, close third person, past tense, no graphic violence.',
        placeholder: 'Wry and tense. Close third person, past tense.',
    }),
    characters: Object.freeze({
        question: 'Who are the main characters? Give each a name and a line about them.',
        hint: 'One per line, such as: Mira Vale: a smuggler who owes the wrong people.',
        placeholder: 'Mira Vale: a smuggler who owes the wrong people.',
    }),
    outline: Object.freeze({
        question: 'Where does the story open, and where should the first chapter go?',
        hint: 'Lines such as Chapter 1: Title, - a scene, and Beat: what happens first. Plain notes work too.',
        placeholder: 'Chapter 1: Low Tide\n- Mira loses the cargo at the docks\nBeat: Mira watches the customs boat circle her skiff.',
    }),
});

/** What the wizard says after it drafts a field. */
const DRAFTED = Object.freeze({
    title: 'I drafted a title. Edit it in the checklist if it is not quite right.',
    premise: 'I drafted the premise and genre. Edit it in the checklist if it is not quite right.',
    tone: 'I drafted the tone and rules. Edit them in the checklist if they are not quite right.',
    characters: 'I drafted the main characters. Edit them in the checklist if they are not quite right.',
    outline: 'I drafted the opening outline and beats. Edit them in the checklist if they are not quite right.',
    opening: 'I drafted an opening passage. Read it in the preview before you commit.',
});

const EMPTY_PREVIEW = Object.freeze({
    title: 'No title yet',
    premise: 'No premise yet',
    tone: 'No tone or rules yet',
    characters: 'No characters yet',
    outline: 'No outline yet',
});

const SKIPPED_TEXT = 'Skipped for now.';

const RESPONSE_LENGTHS = Object.freeze({ title: 60, premise: 400, tone: 400, characters: 1200, outline: 900, opening: 900 });

const WIZARD_SYSTEM = [
    'You are a story development partner helping a writer set up a new story before the first page is written.',
    'Write exactly the piece the writer asks for, shaped by their notes, and keep every choice they have already made.',
    'Write in British English. Follow the reply format to the letter.',
].join(' ');

const TASKS = Object.freeze({
    title: Object.freeze({
        generate: 'Suggest one strong, memorable title for this story.',
        refine: 'Improve the working title below. Keep its spirit and make it sharper.',
        format: 'Reply with the title alone on one line, with no quotes and no commentary.',
    }),
    premise: Object.freeze({
        generate: 'Write the premise and genre for this story.',
        refine: 'Revise the premise and genre below. Keep the writer\'s choices and make it clearer and more compelling.',
        format: 'Reply in plain text: a first line starting with "Genre:", then a premise of two to four sentences naming the protagonist, what they want and what stands in their way. Stay under 120 words.',
    }),
    tone: Object.freeze({
        generate: 'Write the tone and writing rules for this story.',
        refine: 'Revise the tone and writing rules below. Keep the writer\'s choices and make each rule concrete.',
        format: 'Reply in plain text as four to seven short lines, each a rule the prose follows: tone, point of view, tense, pacing, content limits and style. Stay under 120 words.',
    }),
    characters: Object.freeze({
        generate: 'Create the main characters for this story.',
        refine: 'Develop the characters below. Keep their names and the facts the writer gave, and sharpen each description.',
        format: 'Reply with a JSON array and nothing else. Give two to five items, each with "name" (the name the story uses), "keys" (one to four names or nicknames the story uses for them) and "description" (two to four sentences: their role in the story, how they look, what they want and how they speak).',
    }),
    outline: Object.freeze({
        generate: 'Plan the opening of this story.',
        refine: 'Revise the opening outline below. Keep the writer\'s chapters and beats, and make each one concrete.',
        format: 'Reply with a JSON object and nothing else, with "chapters" (two to four items, each with "title" and "scenes", a list of one to three one-sentence scene summaries) and "beats" (one to three short directions for the very first passages, in order).',
    }),
    opening: Object.freeze({
        generate: 'Write the opening passage of Chapter 1.',
        refine: 'Revise the opening passage below. Keep its events and voice, and make the prose sharper.',
        format: 'Reply with the passage alone: about 250 to 400 words of finished prose that follows the tone and rules, starts the first scene and stops at a natural pause. Leave out titles, headings and commentary.',
    }),
});

const NAME_STOPWORDS = new Set([
    'note', 'notes', 'here', 'sure', 'title', 'premise', 'genre', 'tone', 'rules', 'summary', 'characters', 'character',
    'outline', 'chapter', 'scene', 'beat', 'beats', 'okay', 'ok', 'certainly', 'answer', 'json', 'example', 'description',
]);

const REFUSAL = /^(?:i\s*(?:can(?:no|')t|cannot|am unable|won't|will not|'m (?:sorry|unable))|as an ai|sorry,)/iu;
const PREFACE = /^(?:sure|okay|ok|certainly|of course|absolutely|here(?:'s| is| are)|below is)\b[^\n]*[:!.]\s*$/iu;

// ---------------------------------------------------------------- small text helpers

function isPlain(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cleanLine(value, max) {
    return String(value ?? '').replace(/\s+/gu, ' ').trim().slice(0, max).trim();
}

function cleanBlock(value, max) {
    return String(value ?? '')
        .replace(/\r\n?/gu, '\n')
        .replace(/[ \t]+\n/gu, '\n')
        .replace(/\n{3,}/gu, '\n\n')
        .trim()
        .slice(0, max)
        .trim();
}

function sameText(a, b) {
    return cleanLine(a, 400).toLowerCase() === cleanLine(b, 400).toLowerCase();
}

function hasLetters(value) {
    return /\p{L}/u.test(String(value ?? ''));
}

function uniqueText(list) {
    const seen = new Set();
    const out = [];
    for (const item of list) {
        const key = String(item).toLowerCase();
        if (!item || seen.has(key)) continue;
        seen.add(key);
        out.push(item);
    }
    return out;
}

/** Strips reasoning tags and a code fence, and normalises line endings. */
function stripReply(text) {
    let value = String(text ?? '')
        .replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/giu, '')
        .replace(/\r\n?/gu, '\n')
        .trim();
    const fence = value.match(/^```[\w-]*[^\S\n]*\n?([\s\S]*?)\n?```$/u);
    if (fence) value = fence[1].trim();
    return value;
}

/** Drops a chatty first line ("Sure! Here is the premise:") when more text follows it. */
function dropPreface(text) {
    const lines = String(text ?? '').split('\n');
    while (lines.length > 1 && (PREFACE.test(lines[0].trim()) || !lines[0].trim())) lines.shift();
    return lines.join('\n').trim();
}

function tryParse(value) {
    try {
        return JSON.parse(value);
    } catch {
        try {
            return JSON.parse(value.replace(/,\s*([\]}])/gu, '$1'));
        } catch {
            return undefined;
        }
    }
}

/** A JSON object or array from a model reply that may wrap it in a fence, reasoning or chatter. */
export function parseJsonValue(reply) {
    const value = stripReply(reply)
        .replace(/[\u201C\u201D]/gu, '"')
        .replace(/[\u2018\u2019]/gu, '\'');
    const fence = value.match(/```(?:json|JSON)?\s*([\s\S]*?)```/u);
    const text = (fence ? fence[1] : value).trim();
    const direct = tryParse(text);
    if (direct !== undefined && typeof direct === 'object' && direct !== null) return direct;
    const starts = [text.indexOf('{'), text.indexOf('[')].filter((index) => index >= 0);
    if (!starts.length) return null;
    const start = Math.min(...starts);
    const close = text[start] === '{' ? '}' : ']';
    const end = text.lastIndexOf(close);
    if (end <= start) return null;
    const found = tryParse(text.slice(start, end + 1));
    return found !== undefined && typeof found === 'object' ? found : null;
}

// ---------------------------------------------------------------- checklist

/** A checklist with nothing filled in. */
export function emptyChecklist() {
    return { title: '', premise: '', tone: '', characters: [], outline: { chapters: [], beats: [] } };
}

function normaliseKeys(name, raw) {
    const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : [];
    const keys = [name, ...list.map((key) => cleanLine(String(key ?? '').replace(/,/gu, ' '), WIZARD_LIMITS.key))];
    return uniqueText(keys.filter((key) => key && hasLetters(key))).slice(0, WIZARD_LIMITS.keys);
}

/** One character `{ name, keys, description }`, or null when it has no usable name. */
export function normaliseCharacter(raw) {
    if (!isPlain(raw)) return null;
    const name = cleanLine(String(raw.name ?? raw.title ?? raw.character ?? '').replace(/[,[\]{}]/gu, ' ').replace(/^[*_#\s]+|[*_\s]+$/gu, ''), WIZARD_LIMITS.name);
    if (!name || !hasLetters(name)) return null;
    const role = cleanLine(raw.role, 80);
    let description = cleanBlock(raw.description ?? raw.summary ?? raw.bio ?? raw.details ?? raw.content ?? raw.text, WIZARD_LIMITS.description);
    if (role && !description.toLowerCase().includes(role.toLowerCase())) {
        description = cleanBlock([role.replace(/[.\s]+$/u, ''), description].filter(Boolean).join('. '), WIZARD_LIMITS.description);
    }
    return { name, keys: normaliseKeys(name, raw.keys ?? raw.aliases ?? raw.nicknames), description };
}

function normaliseCharacters(raw) {
    const list = Array.isArray(raw) ? raw : [];
    const seen = new Set();
    const out = [];
    for (const item of list) {
        const character = normaliseCharacter(item);
        const key = character?.name.toLowerCase();
        if (!character || seen.has(key)) continue;
        seen.add(key);
        out.push(character);
        if (out.length >= WIZARD_LIMITS.characters) break;
    }
    return out;
}

function chapterTitle(value) {
    return cleanLine(String(value ?? '').replace(/^chapter\s+[\w]+\s*[:.)\-\u2013]\s*/iu, ''), WIZARD_LIMITS.title);
}

function sceneText(item) {
    const value = typeof item === 'string' ? item : isPlain(item) ? item.summary ?? item.description ?? item.title ?? item.text : '';
    return cleanLine(value, WIZARD_LIMITS.scene);
}

function beatText(item) {
    const value = typeof item === 'string' ? item : isPlain(item) ? item.text ?? item.beat ?? item.description ?? item.summary : '';
    return cleanBlock(value, WIZARD_LIMITS.beat);
}

/** `{ chapters: [{ title, scenes }], beats }`, every list bounded. */
export function normaliseOutlinePlan(raw) {
    const source = Array.isArray(raw) ? { chapters: raw } : isPlain(raw) ? raw : {};
    const rawChapters = Array.isArray(source.chapters) ? source.chapters : Array.isArray(source.outline) ? source.outline : [];
    const chapters = [];
    for (const item of rawChapters) {
        const title = chapterTitle(typeof item === 'string' ? item : item?.title ?? item?.name ?? item?.heading);
        if (!title || !hasLetters(title)) continue;
        const scenes = (Array.isArray(item?.scenes) ? item.scenes : []).map(sceneText).filter(hasLetters).slice(0, WIZARD_LIMITS.scenes);
        chapters.push({ title, scenes });
        if (chapters.length >= WIZARD_LIMITS.chapters) break;
    }
    const rawBeats = Array.isArray(source.beats) ? source.beats : Array.isArray(source.openingBeats) ? source.openingBeats : (source.beat ? [source.beat] : []);
    const beats = uniqueText(rawBeats.map(beatText).filter(hasLetters)).slice(0, WIZARD_LIMITS.beats);
    return { chapters, beats };
}

/** A checklist with every field present, cleaned and within its limits. */
export function normaliseChecklist(raw) {
    const source = isPlain(raw) ? raw : {};
    return {
        title: cleanLine(source.title, WIZARD_LIMITS.title),
        premise: cleanBlock(source.premise, WIZARD_LIMITS.text),
        tone: cleanBlock(source.tone, WIZARD_LIMITS.text),
        characters: normaliseCharacters(source.characters),
        outline: normaliseOutlinePlan(source.outline),
    };
}

export function isFieldDone(field, value) {
    switch (field) {
        case 'title':
        case 'premise':
        case 'tone':
            return hasLetters(value);
        case 'characters':
            return Array.isArray(value) && value.length > 0;
        case 'outline':
            return Boolean(value) && ((value.chapters?.length ?? 0) > 0 || (value.beats?.length ?? 0) > 0);
        default:
            return false;
    }
}

/** `{ done, total, percent, fields: { title: true, ... } }` for a checklist. */
export function checklistProgress(checklist) {
    const list = normaliseChecklist(checklist);
    const fields = Object.fromEntries(WIZARD_FIELDS.map((field) => [field, isFieldDone(field, list[field])]));
    const done = Object.values(fields).filter(Boolean).length;
    return { done, total: WIZARD_FIELDS.length, percent: Math.round((done / WIZARD_FIELDS.length) * 100), fields };
}

/** The editable text form of a field: plain text, `Name: description` lines, or outline lines. */
export function formatField(field, value) {
    if (field === 'characters') {
        return (Array.isArray(value) ? value : []).map((character) => {
            const extra = (character.keys ?? []).filter((key) => !sameText(key, character.name));
            const label = extra.length ? [character.name, `[${extra.join(', ')}]`].join(' ') : character.name;
            return character.description ? [label, character.description].join(': ') : label;
        }).join('\n');
    }
    if (field === 'outline') {
        const plan = normaliseOutlinePlan(value);
        const lines = [];
        plan.chapters.forEach((chapter, index) => {
            lines.push(`Chapter ${index + 1}: ${chapter.title}`);
            for (const scene of chapter.scenes) lines.push(`- ${scene}`);
        });
        for (const beat of plan.beats) lines.push(`Beat: ${beat.replace(/\s*\n\s*/gu, ' ')}`);
        return lines.join('\n');
    }
    return String(value ?? '');
}

/** One short line for the checklist preview. */
export function fieldPreview(field, value, max = 160) {
    let text = '';
    if (field === 'characters') {
        text = (Array.isArray(value) ? value : []).map((character) => character.name).join(', ');
    } else if (field === 'outline') {
        const plan = normaliseOutlinePlan(value);
        const chapters = plan.chapters.map((chapter) => chapter.title).join(', ');
        text = [chapters, plan.beats[0]].filter(Boolean).join(' / ');
    } else {
        text = String(value ?? '');
    }
    text = text.replace(/\s+/gu, ' ').trim();
    return text.length > max ? `${text.slice(0, max - 1).trimEnd()}\u2026` : text;
}

// ---------------------------------------------------------------- wizard state

export function normaliseWizardState(raw) {
    const source = isPlain(raw) ? raw : {};
    const answers = {};
    for (const field of WIZARD_FIELDS) {
        const answer = cleanBlock(source.answers?.[field], WIZARD_LIMITS.answer);
        if (answer) answers[field] = answer;
    }
    const skipped = uniqueText((Array.isArray(source.skipped) ? source.skipped : []).filter((field) => WIZARD_FIELDS.includes(field)));
    const log = (Array.isArray(source.log) ? source.log : [])
        .filter((item) => isPlain(item) && (item.from === 'wizard' || item.from === 'writer'))
        .map((item) => ({ from: item.from, text: cleanBlock(item.text, WIZARD_LIMITS.logText) }))
        .filter((item) => item.text)
        .slice(-WIZARD_LIMITS.log);
    const state = {
        version: 1,
        stage: source.stage === 'preview' ? 'preview' : 'ask',
        focus: WIZARD_FIELDS.includes(source.focus) ? source.focus : '',
        checklist: normaliseChecklist(source.checklist),
        answers,
        skipped,
        log,
        opening: cleanBlock(source.opening, WIZARD_LIMITS.opening),
        writeOpening: source.writeOpening === true,
        confirmGlobalRules: source.confirmGlobalRules === true,
    };
    if (Number.isFinite(source.updatedAt)) state.updatedAt = source.updatedAt;
    if (Number.isFinite(source.committedAt)) state.committedAt = source.committedAt;
    return state;
}

export function emptyWizardState() {
    return normaliseWizardState({});
}

function draftBytes(value) {
    return new TextEncoder().encode(JSON.stringify(value)).length;
}

/**
 * The draft as saved in chat metadata, at most 32 KiB: the oldest conversation lines go first,
 * then the raw answers. Null when the wizard holds nothing worth keeping.
 */
export function serialiseDraft(state) {
    const value = normaliseWizardState(state);
    const filled = checklistProgress(value.checklist).done > 0 || Object.keys(value.answers).length > 0
        || value.skipped.length > 0 || value.log.length > 0 || Boolean(value.opening);
    if (!filled) return null;
    while (draftBytes(value) > WIZARD_LIMITS.draftBytes && value.log.length) value.log.shift();
    for (const field of [...WIZARD_FIELDS].reverse()) {
        if (draftBytes(value) <= WIZARD_LIMITS.draftBytes) break;
        delete value.answers[field];
    }
    if (draftBytes(value) > WIZARD_LIMITS.draftBytes) value.opening = '';
    return value;
}

/**
 * The question the wizard asks next: the field the writer asked to revisit, else the first field
 * that is neither filled nor skipped. Null when every field is filled or skipped.
 */
export function nextQuestion(state) {
    const value = normaliseWizardState(state);
    const progress = checklistProgress(value.checklist);
    const pending = (field) => !progress.fields[field] && !value.skipped.includes(field);
    const field = value.focus && !progress.fields[value.focus]
        ? value.focus
        : WIZARD_FIELDS.find(pending);
    if (!field) return null;
    return {
        field,
        label: FIELD_LABELS[field],
        ...QUESTIONS[field],
        step: WIZARD_FIELDS.indexOf(field) + 1,
        total: WIZARD_FIELDS.length,
    };
}

function pushLog(state, from, text) {
    const line = cleanBlock(text, WIZARD_LIMITS.logText);
    if (!line) return state.log;
    return [...state.log, { from, text: line }].slice(-WIZARD_LIMITS.log);
}

/** Sets one field (already in checklist shape), clears its skip and focus. Pure. */
export function setFieldValue(state, field, value) {
    const next = normaliseWizardState(state);
    if (!WIZARD_FIELDS.includes(field)) return next;
    next.checklist = normaliseChecklist({ ...next.checklist, [field]: value });
    next.skipped = next.skipped.filter((item) => item !== field);
    if (next.focus === field) next.focus = '';
    return next;
}

/**
 * Records the writer's answer to a question. Text fields take the answer as their value; characters
 * and outline take what can be read from it, and otherwise keep it for the model to shape. Pure.
 */
export function applyAnswer(state, field, text) {
    const answer = cleanBlock(text, WIZARD_LIMITS.answer);
    const next = normaliseWizardState(state);
    if (!WIZARD_FIELDS.includes(field) || !answer) return next;
    next.log = pushLog(next, 'wizard', QUESTIONS[field].question);
    next.log = pushLog(next, 'writer', answer);
    next.answers = { ...next.answers, [field]: answer };
    const parsed = parseFieldReply(field, answer, { loose: true });
    if (parsed.ok) return setFieldValue(next, field, parsed.value);
    // Kept as a note and passed over for now: Suggest one shapes it into the field.
    next.skipped = uniqueText([...next.skipped, field]);
    if (next.focus === field) next.focus = '';
    return next;
}

/** Skips the current question; the field stays empty and can be asked again. Pure. */
export function skipField(state, field) {
    const next = normaliseWizardState(state);
    if (!WIZARD_FIELDS.includes(field)) return next;
    next.log = pushLog(next, 'wizard', QUESTIONS[field].question);
    next.log = pushLog(next, 'writer', SKIPPED_TEXT);
    next.skipped = uniqueText([...next.skipped, field]);
    if (next.focus === field) next.focus = '';
    return next;
}

/** Asks a field's question again. Pure. */
export function focusField(state, field) {
    const next = normaliseWizardState(state);
    if (!WIZARD_FIELDS.includes(field)) return next;
    next.skipped = next.skipped.filter((item) => item !== field);
    next.focus = field;
    next.stage = 'ask';
    return next;
}

// ---------------------------------------------------------------- prompts

function checklistSummary(list) {
    const lines = [];
    if (list.title) lines.push(`Title: ${list.title}`);
    if (list.premise) lines.push(`Premise and genre:\n${list.premise}`);
    if (list.tone) lines.push(`Tone and rules:\n${list.tone}`);
    if (list.characters.length) lines.push(`Main characters:\n${formatField('characters', list.characters)}`);
    if (isFieldDone('outline', list.outline)) lines.push(`Opening outline:\n${formatField('outline', list.outline)}`);
    return lines.join('\n\n');
}

function answerSummary(answers, skip) {
    return WIZARD_FIELDS
        .filter((field) => field !== skip && answers[field])
        .map((field) => `- ${FIELD_LABELS[field]}: ${answers[field]}`)
        .join('\n');
}

/**
 * The request for one field (or the `opening` passage): `{ systemPrompt, prompt, responseLength }`.
 * A filled field is refined, an empty one generated, from the checklist and the writer's answers.
 * `note` is an extra instruction for this request; `story` an excerpt of a manuscript already begun.
 */
export function buildFieldPrompt(field, state, { note = '', story = '' } = {}) {
    const task = TASKS[field];
    if (!task) throw new Error('The wizard does not know that field.');
    const value = normaliseWizardState(state);
    const list = value.checklist;
    const current = field === 'opening' ? value.opening : formatField(field, list[field]);
    const refining = field === 'opening' ? Boolean(value.opening) : isFieldDone(field, list[field]);
    const label = field === 'opening' ? 'Opening passage' : FIELD_LABELS[field];
    const parts = [refining ? task.refine : task.generate];
    const known = checklistSummary(field === 'opening' ? list : { ...list, [field]: field === 'characters' ? [] : field === 'outline' ? { chapters: [], beats: [] } : '' });
    if (known) parts.push(`The story setup so far:\n${known}`);
    const answers = answerSummary(value.answers, refining || field === 'opening' ? null : field);
    if (answers) parts.push(`The writer's notes:\n${answers}`);
    const own = field === 'opening' ? '' : value.answers[field];
    if (own && !refining) parts.push(`The writer's answer for this part:\n${own}`);
    if (field === 'opening') {
        const first = list.outline.chapters[0];
        const direction = list.outline.beats[0] || first?.scenes[0] || '';
        if (first) parts.push(`Chapter 1: ${first.title}`);
        if (direction) parts.push(`Open with this beat: ${direction}`);
    }
    if (refining) parts.push(`Current ${label.toLowerCase()}:\n${current}`);
    const extra = cleanBlock(note, 600);
    if (extra) parts.push(`Writer's note for this request: ${extra}`);
    const excerpt = cleanBlock(story, 3000);
    if (excerpt) parts.push(`The manuscript so far (end):\n${excerpt}`);
    parts.push(task.format);
    return { systemPrompt: WIZARD_SYSTEM, prompt: parts.join('\n\n'), responseLength: RESPONSE_LENGTHS[field] };
}

// ---------------------------------------------------------------- reply parsing

function parseTitle(text) {
    const lines = dropPreface(text).split('\n').map((line) => line.trim()).filter(Boolean);
    let line = lines[0] ?? '';
    const quoted = line.match(/["\u201C]([^"\u201D]{2,120})["\u201D]/u);
    if (quoted && /^(?:sure|okay|here|title|how about|i suggest|suggested)/iu.test(line)) line = quoted[1];
    line = line
        .replace(/^#+\s*/u, '')
        .replace(/^\*\*|\*\*$/gu, '')
        .replace(/^(?:working\s+)?title\s*[:\-\u2013]\s*/iu, '')
        .trim();
    if (/^(["\u201C]).*(["\u201D])$/u.test(line) || /^'.*'$/u.test(line)) line = line.slice(1, -1).trim();
    return cleanLine(line.replace(/[.\s]+$/u, ''), WIZARD_LIMITS.title);
}

const CHARACTER_LINE = /^(.{1,80}?)\s*(?:\[([^\]]*)\])?\s*(?::|\s[-\u2013]\s)\s*(.+)$/u;

const SENTENCE_START = /^(?:i|i'm|we|my|our|maybe|perhaps|probably|not|no|there|it|they|he|she|you|so|well)\b/iu;
const NAME_PARTICLES = new Set(['of', 'the', 'de', 'del', 'van', 'von', 'der', 'al', 'el', 'la', 'le', 'du', 'da', 'di', 'bin', 'ibn', 'and']);

function plausibleName(name) {
    const value = cleanLine(name, WIZARD_LIMITS.name);
    if (!value || !hasLetters(value) || /[?!.]$/u.test(value)) return false;
    if (value.split(/\s+/u).length > 6) return false;
    return !NAME_STOPWORDS.has(value.toLowerCase());
}

/** A bare name in loose text: short, and every word capitalised (or a particle such as 'of'), or written in a script without case. */
function looksLikeName(value) {
    const words = cleanLine(value, WIZARD_LIMITS.name).split(/\s+/u).filter(Boolean);
    if (!words.length || words.length > 4 || !plausibleName(value)) return false;
    if (!/^[\p{Lu}\p{Lo}]/u.test(words[0])) return false;
    return words.every((word) => /^[\p{Lu}\p{Lo}\p{N}]/u.test(word) || NAME_PARTICLES.has(word.toLowerCase()));
}

/** Characters from `Name: description` lines (and, loosely, `Name, description` or a bare name). */
function parseCharacterLines(text, loose) {
    const segments = String(text ?? '')
        .split(loose ? /\n|;/u : /\n/u)
        .map((line) => line.replace(/^\s*(?:[-*\u2022]|\d+[.)])\s*/u, '').replace(/\*\*|__/gu, '').trim())
        .filter(Boolean);
    const out = [];
    for (const segment of segments) {
        const match = segment.match(CHARACTER_LINE);
        if (match && plausibleName(match[1]) && (!loose || (match[1].split(/\s+/u).length <= 4 && !SENTENCE_START.test(match[1])))) {
            out.push({ name: match[1], keys: match[2] ? match[2].split(',') : [], description: match[3] });
            continue;
        }
        if (!loose) continue;
        const comma = segment.match(/^([^,]{1,60}),\s*(.+)$/u);
        if (comma && looksLikeName(comma[1])) {
            out.push({ name: comma[1], description: comma[2] });
        } else if (looksLikeName(segment)) {
            out.push({ name: segment, description: '' });
        }
    }
    return normaliseCharacters(out);
}

const CHAPTER_LINE = /^(?:#+\s*)?(?:\*\*)?(?:chapter\b|ch\.)\s*([\w]+)?\s*[:.)\-\u2013]?\s*(.*?)(?:\*\*)?$/iu;
const BEAT_LINE = /^(?:opening\s+)?beats?\s*\d*\s*[:.)\-\u2013]\s*(.+)$/iu;
const SCENE_LINE = /^(?:[-*\u2022]|\d+[.)]|scene\s*\d*\s*[:.)\-\u2013])\s*(.+)$/iu;

/** An outline from `Chapter 1: Title`, `- scene` and `Beat: text` lines; loosely, plain notes become one beat. */
function parseOutlineLines(text, loose) {
    const chapters = [];
    const beats = [];
    const free = [];
    for (const raw of String(text ?? '').split('\n')) {
        const line = raw.trim();
        if (!line) continue;
        const beat = line.match(BEAT_LINE);
        if (beat) {
            beats.push(beat[1]);
            continue;
        }
        const chapter = line.match(CHAPTER_LINE);
        if (chapter) {
            const number = `Chapter ${chapter[1] || chapters.length + 1}`;
            chapters.push({ title: cleanLine(chapter[2], WIZARD_LIMITS.title) || number, scenes: [] });
            continue;
        }
        const scene = line.match(SCENE_LINE);
        if (scene) {
            if (!chapters.length) chapters.push({ title: 'Chapter 1', scenes: [] });
            chapters.at(-1).scenes.push(scene[1]);
            continue;
        }
        free.push(line);
    }
    if (!chapters.length && !beats.length && loose && free.length) beats.push(free.join(' '));
    return normaliseOutlinePlan({ chapters, beats });
}

/**
 * Reads a model reply (or, with `loose`, the writer's own text) for one field.
 * Returns `{ ok: true, value }` in checklist shape, or `{ ok: false, error }` for an empty, refused
 * or unreadable reply. JSON is read for characters and outline, with line formats as a fallback.
 */
export function parseFieldReply(field, text, { loose = false } = {}) {
    const fail = (error) => ({ ok: false, value: null, error });
    const reply = stripReply(text);
    if (!reply || !hasLetters(reply)) return fail('The reply was empty. Try again, or write it yourself.');
    if (!loose && REFUSAL.test(reply)) return fail('The model did not answer. Try again, or write it yourself.');
    switch (field) {
        case 'title': {
            const title = parseTitle(reply);
            return hasLetters(title) ? { ok: true, value: title } : fail('No title came back. Try again, or write one yourself.');
        }
        case 'premise':
        case 'tone': {
            const value = cleanBlock(loose ? reply : dropPreface(reply), WIZARD_LIMITS.text);
            return hasLetters(value) ? { ok: true, value } : fail('Nothing usable came back. Try again, or write it yourself.');
        }
        case 'opening': {
            const value = cleanBlock(dropPreface(reply).replace(/^#+[^\n]*\n+/u, ''), WIZARD_LIMITS.opening);
            return hasLetters(value) ? { ok: true, value } : fail('No passage came back. Try again, or write it yourself.');
        }
        case 'characters': {
            const json = loose ? null : parseJsonValue(reply);
            const list = Array.isArray(json) ? json : Array.isArray(json?.characters) ? json.characters : null;
            let characters = list ? normaliseCharacters(list) : parseCharacterLines(reply, loose);
            if (list && !characters.length) characters = parseCharacterLines(list.filter((item) => typeof item === 'string').join('\n'), false);
            return characters.length ? { ok: true, value: characters } : fail('No characters could be read from the reply. Try again, or add them by hand.');
        }
        case 'outline': {
            const json = loose ? null : parseJsonValue(reply);
            const plan = json ? normaliseOutlinePlan(json) : parseOutlineLines(reply, loose);
            const fallback = json && !isFieldDone('outline', plan) ? parseOutlineLines(reply, false) : plan;
            return isFieldDone('outline', fallback) ? { ok: true, value: fallback } : fail('No outline could be read from the reply. Try again, or add it by hand.');
        }
        default:
            return fail('The wizard does not know that field.');
    }
}

// ---------------------------------------------------------------- routing

/**
 * The role a wizard request runs on. Fields use the Prewriter; when the Prewriter follows the active
 * connection but Workshop Brainstorming has a saved one, that connection is used instead, with the
 * Prewriter's temperature. The opening passage is prose, so it uses Prose Continuation.
 */
export function wizardRoute(settings, field) {
    if (field === 'opening') return { role: ROLE_CONTINUATION, temperature: null };
    const prewriter = resolveRoleRoute(settings, ROLE_PREWRITER);
    if (prewriter.connectionProfileId) return { role: ROLE_PREWRITER, temperature: null };
    const workshop = resolveRoleRoute(settings, ROLE_WORKSHOP);
    if (workshop.connectionProfileId) return { role: ROLE_WORKSHOP, temperature: prewriter.temperature ?? null };
    return { role: ROLE_PREWRITER, temperature: null };
}

/** The draft as a model may see it: people switched Off in the Cast are left out of the list and of the writer's answer. */
export function draftForModel(state, cast) {
    const value = normaliseWizardState(state);
    const held = value.checklist.characters.filter((character) => isOffName(cast, character.name));
    value.checklist.characters = value.checklist.characters.filter((character) => !held.includes(character));
    if (value.answers.characters) value.answers.characters = withoutOffPeople(cast, value.answers.characters);
    return { state: value, held };
}

/** Drafts or refines one field through the routed role. Resolves to the parsed value; throws with a message the writer can act on. */
export async function requestField(field, state, { note = '', signal } = {}) {
    const draft = draftForModel(state, normaliseCast(api.getStudioMeta('cast')));
    const request = buildFieldPrompt(field, draft.state, { note, story: storyExcerpt(3000) });
    const route = wizardRoute(api.getSettings(), field);
    const reply = await api.runRoleRequest(route.role, {
        kind: 'wizard',
        systemPrompt: request.systemPrompt,
        prompt: request.prompt,
        responseLength: request.responseLength,
        temperature: route.temperature,
        signal,
    });
    const parsed = parseFieldReply(field, reply);
    if (!parsed.ok) throw new Error(parsed.error);
    return field === 'characters' ? normaliseCharacters([...draft.held, ...parsed.value]) : parsed.value;
}

// ---------------------------------------------------------------- commit plan

function rulesSectionBody(list) {
    const lines = [];
    if (list.title) lines.push(`Title: ${list.title}`);
    // Each part sits under its own label line, so a premise that opens with 'Genre:' still reads cleanly.
    if (list.premise) lines.push(`Premise and genre:\n${list.premise}`);
    if (list.tone) lines.push(`Tone and rules:\n${list.tone}`);
    return lines.join('\n');
}

/** The `[Story setup]` section for the Story Rules, or '' when there is nothing to add. */
export function buildRulesSection(checklist) {
    const list = normaliseChecklist(checklist);
    if (!list.premise && !list.tone) return '';
    return [RULES_SECTION_START, rulesSectionBody(list), RULES_SECTION_END].join('\n');
}

/**
 * Merges the setup section into existing rules: an earlier wizard section is replaced in place,
 * otherwise the section is appended. Text outside the section is never changed.
 */
export function mergeRules(existing, section) {
    const before = String(existing ?? '');
    if (!section) return before;
    const start = before.indexOf(RULES_SECTION_START);
    const end = start >= 0 ? before.indexOf(RULES_SECTION_END, start) : -1;
    if (start >= 0 && end > start) {
        return [before.slice(0, start), section, before.slice(end + RULES_SECTION_END.length)].join('');
    }
    return before.trim() ? [before.replace(/\s+$/u, ''), section].join('\n\n') : section;
}

function entryNames(entry) {
    return [entry?.comment, entry?.displayName, ...(Array.isArray(entry?.key) ? entry.key : [])].map((value) => cleanLine(value, 200).toLowerCase()).filter(Boolean);
}

function entryMatches(entry, character) {
    if (!entry || typeof entry !== 'object') return false;
    const names = entryNames(entry);
    return names.includes(character.name.toLowerCase());
}

function characterContent(character) {
    return cleanBlock(character.description ? [character.name, character.description].join(': ') : character.name, WIZARD_LIMITS.description + WIZARD_LIMITS.name + 2);
}

/** Existing entry text plus the new description, unless the entry already holds it. */
export function mergeEntryContent(existing, addition) {
    const before = String(existing ?? '');
    const add = String(addition ?? '').trim();
    if (!add || before.includes(add)) return before;
    return before.trim() ? [before.replace(/\s+$/u, ''), add].join('\n\n') : add;
}

function mergeKeys(existing, keys) {
    return uniqueText([...(Array.isArray(existing) ? existing : []), ...keys].map((key) => String(key ?? '').trim()).filter(Boolean));
}

function headingTitle(text) {
    const value = cleanLine(text, 400);
    if (value.length <= 120) return value;
    const cut = value.slice(0, 119);
    const space = cut.lastIndexOf(' ');
    return `${cut.slice(0, space > 70 ? space : 119).trimEnd()}\u2026`;
}

/**
 * Everything a Commit would write, as a list of operations. Pure: `existing` describes the chat as it
 * is now (`title`, `rules: { target, text }`, `book`, `entries`, `outline`, `beats`, `chatLength`,
 * `firstIndex`, `cast`, `chatKey`). New characters join the Cast; a name an older Codex entry already
 * covers stays an entry. Nothing is ever deleted: existing entries are extended or kept, existing
 * rules keep every line outside the wizard's own section, and existing headings and beats stay.
 */
export function planCommit(state, existing = {}) {
    const wizard = normaliseWizardState(state);
    const list = wizard.checklist;
    const source = isPlain(existing) ? existing : {};
    const ops = [];

    if (list.title) {
        const previous = cleanLine(source.title, WIZARD_LIMITS.title);
        ops.push({ type: 'title', action: previous === list.title ? 'keep' : previous ? 'update' : 'create', value: list.title, previous });
    }

    const section = buildRulesSection(list);
    if (section) {
        const target = source.rules?.target === 'card' ? 'card' : 'global';
        const previous = String(source.rules?.text ?? '');
        const text = mergeRules(previous, section);
        const changed = text !== previous;
        const replacing = previous.includes(RULES_SECTION_START) && previous.includes(RULES_SECTION_END);
        ops.push({
            type: 'rules',
            action: changed ? (replacing ? 'update' : 'append') : 'keep',
            target,
            text,
            previous,
            section,
            fromGeneral: target === 'card' && source.rules?.fromGeneral === true,
            needsConfirm: changed && target === 'global',
            confirmed: target !== 'global' || wizard.confirmGlobalRules,
        });
    }

    const book = cleanLine(source.book, 200);
    const entries = (Array.isArray(source.entries) ? source.entries : []).filter((entry) => !entry?.[CAST_MARK]);
    const people = normaliseCast(source.cast).people;
    const entryOps = [];
    for (const character of list.characters) {
        const person = people.find((item) => sameName(item, character.name));
        if (person) {
            const addition = cleanBlock(character.description, WIZARD_LIMITS.description);
            const known = !addition || Object.values(person).some((text) => typeof text === 'string' && text.includes(addition));
            entryOps.push({ type: 'person', action: known ? 'keep' : 'update', id: person.id, name: person.name, addition });
            continue;
        }
        const matches = entries.filter((entry) => entryMatches(entry, character));
        const local = book ? matches.find((entry) => String(entry.world ?? '') === book) : null;
        const addition = characterContent(character);
        if (local) {
            const keys = mergeKeys(local.key, character.keys);
            const content = mergeEntryContent(local.content, addition);
            const changed = content !== String(local.content ?? '') || keys.length !== (Array.isArray(local.key) ? local.key.length : 0);
            entryOps.push({ type: 'entry', action: changed ? 'update' : 'keep', name: character.name, world: book, uid: local.uid, keys, content, addition });
        } else if (matches.length) {
            // Shared books (character or global) are left alone; the Codex already knows the name.
            entryOps.push({ type: 'entry', action: 'keep', name: character.name, world: String(matches[0].world ?? ''), uid: matches[0].uid, reason: 'elsewhere' });
        } else {
            entryOps.push({
                type: 'person',
                action: 'create',
                name: character.name,
                aliases: character.keys.filter((key) => key.toLowerCase() !== character.name.toLowerCase()),
                addition: cleanBlock(character.description, WIZARD_LIMITS.description),
            });
        }
    }
    const needsBook = !book && entryOps.some((op) => op.action === 'create');
    if (needsBook) ops.push({ type: 'book', action: 'create' });
    ops.push(...entryOps);

    const opening = wizard.writeOpening ? wizard.opening : '';
    if (opening) ops.push({ type: 'opening', action: 'create', text: opening });

    const chatLength = Number.isInteger(source.chatLength) && source.chatLength > 0 ? source.chatLength : 0;
    let anchor = null;
    let beatAnchor = null;
    if (opening) {
        anchor = 'opening';
        beatAnchor = 'opening';
    } else if (chatLength > 0) {
        anchor = Number.isInteger(source.firstIndex) && source.firstIndex >= 0 && source.firstIndex < chatLength ? source.firstIndex : 0;
        beatAnchor = chatLength - 1;
    }

    const outline = normalizeOutline(source.outline);
    const first = list.outline.chapters[0];
    if (first) {
        const chapterClash = outline.some((entry) => entry.kind === 'chapter' && (entry.anchor === anchor || sameText(entry.title, first.title)));
        ops.push(anchor === null
            ? { type: 'heading', kind: 'chapter', action: 'skip', title: first.title, reason: 'no-passage' }
            : { type: 'heading', kind: 'chapter', action: chapterClash ? 'keep' : 'create', title: first.title, anchor });
        const scene = first.scenes[0] ? headingTitle(first.scenes[0]) : '';
        if (scene) {
            const sceneClash = outline.some((entry) => entry.kind === 'scene' && sameText(entry.title, scene));
            ops.push(anchor === null
                ? { type: 'heading', kind: 'scene', action: 'skip', title: scene, reason: 'no-passage' }
                : { type: 'heading', kind: 'scene', action: sceneClash ? 'keep' : 'create', title: scene, anchor });
        }
    }

    // A written opening plays the first beat, so the next one waits under it.
    const beat = opening
        ? (list.outline.beats[1] || first?.scenes[1] || '')
        : (list.outline.beats[0] || first?.scenes[0] || '');
    if (beat) {
        const duplicate = normalizeBeats(source.beats).some((item) => item.status === 'pending' && sameText(item.text, beat));
        ops.push(beatAnchor === null
            ? { type: 'beat', action: 'skip', text: beat, reason: 'no-passage' }
            : { type: 'beat', action: duplicate ? 'keep' : 'create', text: beat, anchor: beatAnchor });
    }

    return {
        ops,
        book,
        chatKey: String(source.chatKey ?? ''),
        laterChapters: Math.max(0, list.outline.chapters.length - 1),
    };
}

/** One line per operation for the preview. */
export function describeOp(op) {
    switch (op?.type) {
        case 'title':
            return op.action === 'keep' ? `Title stays: ${op.value}` : `Story title: ${op.value}`;
        case 'rules':
            if (op.action === 'keep') return 'Story Rules already hold this setup.';
            if (op.fromGeneral) return 'Give this card its own rules: a copy of the general rules plus a story setup section. The general rules stay as they are.';
            return op.target === 'card'
                ? (op.action === 'update' ? 'Replace the story setup section in this card\'s rules. Every other rule stays.' : 'Add a story setup section to this card\'s rules. Every existing rule stays.')
                : (op.action === 'update' ? 'Replace the story setup section in the general rules, used by every story. Every other rule stays.' : 'Add a story setup section to the general rules, used by every story. Every existing rule stays.');
        case 'book':
            return 'Create a lorebook for this chat, as the Codex does.';
        case 'person':
            if (op.action === 'create') return `New in the Cast: ${op.name}`;
            return op.action === 'update' ? `Add to ${op.name} in the Cast` : `Already in the Cast: ${op.name}`;
        case 'entry':
            if (op.action === 'create') return `New Codex entry: ${op.name}`;
            if (op.action === 'update') return `Add to the Codex entry: ${op.name}`;
            return op.reason === 'elsewhere'
                ? `Already in the Codex, left as it is: ${op.name} (in ${op.world})`
                : `Already in the Codex: ${op.name}`;
        case 'opening':
            return 'Add the opening passage as the next manuscript block.';
        case 'heading': {
            if (op.kind === 'chapter') {
                if (op.action === 'skip') return `Chapter heading waits for a first passage: ${op.title}`;
                if (op.action === 'keep') return `Chapter heading already in the outline: ${op.title}`;
                return `Chapter heading: ${op.title}`;
            }
            if (op.action === 'skip') return `Scene heading waits for a first passage: ${op.title}`;
            if (op.action === 'keep') return `Scene heading already in the outline: ${op.title}`;
            return `Scene heading: ${op.title}`;
        }
        case 'beat':
            if (op.action === 'skip') return `Beat waits for a first passage: ${op.text}`;
            if (op.action === 'keep') return `Beat already planned: ${op.text}`;
            return `Pending beat: ${op.text}`;
        default:
            return '';
    }
}

// ---------------------------------------------------------------- commit

function emptyResult() {
    return { title: false, rules: false, people: 0, peopleUpdated: 0, created: 0, updated: 0, kept: 0, passage: false, passageIndex: null, headings: 0, beats: 0, skipped: [], errors: [] };
}

/**
 * Runs a plan from `planCommit`. Every host call goes through `deps`, so tests inject them:
 * `assertChat()`, `saveTitle(title)`, `writeRules({ target, text })`, `savePerson({ id, name, aliases, addition })`
 * (resolves to 'created', 'updated' or 'kept'; makes the lorebook when the chat has none),
 * `loadWorldInfo(book)`, `createWorldInfoEntry(book, data)`, `saveWorldInfo(book, data)`,
 * `appendPassage(text)` (resolves to the new block's index), `getStoryMeta()` and `updateStoryMeta(patch)`.
 * A failed step is reported and the rest still run; resolves to the counts of what was written.
 */
export async function applyCommit(plan, deps = {}) {
    const result = emptyResult();
    const ops = Array.isArray(plan?.ops) ? plan.ops : [];
    const step = async (name, work) => {
        try {
            deps.assertChat?.();
            await work();
            return true;
        } catch (error) {
            result.errors.push({ step: name, message: String(error?.message ?? error) });
            return false;
        }
    };

    for (const op of ops) {
        if (op.action === 'keep') result.kept++;
        if (op.action === 'skip') result.skipped.push(op.type);
    }

    const title = ops.find((op) => op.type === 'title' && op.action !== 'keep');
    if (title) {
        await step('title', async () => {
            await deps.saveTitle(title.value);
            result.title = true;
        });
    }

    const rules = ops.find((op) => op.type === 'rules' && op.action !== 'keep');
    if (rules) {
        if (rules.needsConfirm && !rules.confirmed) {
            result.skipped.push('rules');
        } else {
            await step('rules', async () => {
                await deps.writeRules({ target: rules.target, text: rules.text });
                result.rules = true;
            });
        }
    }

    for (const op of ops.filter((item) => item.type === 'person' && (item.action === 'create' || item.action === 'update'))) {
        await step('cast', async () => {
            const done = await deps.savePerson(op);
            if (done === 'created') result.people++;
            else if (done === 'updated') result.peopleUpdated++;
            else result.kept++;
        });
    }

    const writes = ops.filter((op) => op.type === 'entry' && op.action === 'update');
    if (writes.length) {
        const byBook = new Map();
        for (const op of writes) {
            const { world } = op;
            if (!world) continue;
            if (!byBook.has(world)) byBook.set(world, []);
            byBook.get(world).push(op);
        }
        for (const [world, list] of byBook) {
            await step('codex', async () => {
                const data = await deps.loadWorldInfo(world);
                if (!data || !isPlain(data.entries)) throw new Error('The lorebook did not open.');
                let created = 0;
                let updated = 0;
                for (const op of list) {
                    const current = data.entries[op.uid];
                    if (current) {
                        const content = mergeEntryContent(current.content, op.addition);
                        const keys = mergeKeys(current.key, op.keys);
                        if (content === String(current.content ?? '') && keys.length === (current.key?.length ?? 0)) {
                            result.kept++;
                            continue;
                        }
                        data.entries[op.uid] = { ...current, key: keys, content };
                        updated++;
                        continue;
                    }
                    // A matched entry that went away since the preview is written again rather than lost.
                    const entry = deps.createWorldInfoEntry(world, data);
                    if (!entry) throw new Error('The entry could not be added.');
                    Object.assign(entry, newEntryDraft({ comment: op.name, content: op.addition ?? op.content }), { key: [...(op.keys ?? [op.name])] });
                    created++;
                }
                if (!created && !updated) return;
                const saved = await deps.saveWorldInfo(world, data);
                if (saved === null || saved === false) throw new Error('The lorebook changed somewhere else. Nothing was saved to it.');
                result.created += created;
                result.updated += updated;
            });
        }
    }

    const opening = ops.find((op) => op.type === 'opening' && op.action === 'create');
    if (opening) {
        await step('passage', async () => {
            const index = await deps.appendPassage(opening.text);
            if (!Number.isInteger(index) || index < 0) throw new Error('The opening passage was not added.');
            result.passage = true;
            result.passageIndex = index;
        });
    }

    const structure = ops.filter((op) => (op.type === 'heading' || op.type === 'beat') && op.action === 'create');
    if (structure.length) {
        await step('outline', async () => {
            const resolve = (anchor) => (anchor === 'opening' ? result.passageIndex : anchor);
            const meta = deps.getStoryMeta() ?? {};
            let outline = normalizeOutline(meta.outline);
            let beats = normalizeBeats(meta.beats);
            const outlineBefore = JSON.stringify(outline);
            const beatsBefore = JSON.stringify(beats);
            let chapterId = null;
            let headings = 0;
            let added = 0;
            for (const op of structure) {
                const anchor = resolve(op.anchor);
                if (!Number.isInteger(anchor) || anchor < 0) {
                    result.skipped.push(op.type);
                    continue;
                }
                if (op.type === 'beat') {
                    beats = addBeat(beats, { text: op.text, anchor });
                    added++;
                    continue;
                }
                const id = newEntryId(op.kind);
                const parent = op.kind === 'scene'
                    ? chapterId ?? [...outline].reverse().find((entry) => entry.kind === 'chapter' && entry.anchor <= anchor)?.id ?? null
                    : null;
                outline = addEntry(outline, { id, kind: op.kind, title: op.title, anchor, parent });
                if (op.kind === 'chapter') chapterId = id;
                headings++;
            }
            const patch = {};
            if (JSON.stringify(outline) !== outlineBefore) patch.outline = outline;
            if (JSON.stringify(beats) !== beatsBefore) patch.beats = beats;
            if (!Object.keys(patch).length) return;
            if (await deps.updateStoryMeta(patch) === false) throw new Error('The outline could not be saved.');
            result.headings += headings;
            result.beats += added;
        });
    }
    return result;
}

/** The toast after a Commit. */
export function summariseCommit(result) {
    const parts = [];
    if (result.title) parts.push('title saved');
    if (result.rules) parts.push('Story Rules updated');
    if (result.people) parts.push(result.people === 1 ? '1 person added to the Cast' : `${result.people} people added to the Cast`);
    if (result.peopleUpdated) parts.push(result.peopleUpdated === 1 ? '1 person in the Cast extended' : `${result.peopleUpdated} people in the Cast extended`);
    if (result.created) parts.push(result.created === 1 ? '1 new Codex entry' : `${result.created} new Codex entries`);
    if (result.updated) parts.push(result.updated === 1 ? '1 Codex entry extended' : `${result.updated} Codex entries extended`);
    if (result.passage) parts.push('opening passage added');
    if (result.headings) parts.push(result.headings === 1 ? '1 outline heading' : `${result.headings} outline headings`);
    if (result.beats) parts.push(result.beats === 1 ? '1 pending beat' : `${result.beats} pending beats`);
    const done = parts.length ? `Story setup committed: ${parts.join(', ')}.` : 'Nothing new to write: the story already holds this setup.';
    if (!result.errors.length) return done;
    return `${done} Some steps did not finish: ${result.errors.map((error) => error.message).join(' ')}`;
}

// ---------------------------------------------------------------- host storage

let metaWrites = Promise.resolve();

/**
 * Writes `title` and `wizard` into this chat's Story Mode metadata, keeping every other key, and
 * only while `metadata` is still the open chat's. Rolls back when the save fails.
 */
export function saveStoryKeys(patch, metadata = api.ctx().chatMetadata) {
    const write = metaWrites.catch(() => {}).then(async () => {
        const context = api.ctx();
        if (!metadata || context.chatMetadata !== metadata) return false;
        const previous = metadata[CHAT_KEY];
        const next = { ...(isPlain(previous) ? previous : {}) };
        for (const key of ['title', 'wizard']) {
            if (!Object.hasOwn(patch, key)) continue;
            if (patch[key] === null || patch[key] === undefined || patch[key] === '') delete next[key];
            else next[key] = patch[key];
        }
        metadata[CHAT_KEY] = next;
        try {
            if (await context.saveMetadata({ throwOnError: true }) !== true) throw new Error('The story setup could not be saved.');
        } catch (error) {
            if (metadata[CHAT_KEY] === next) {
                if (previous === undefined) delete metadata[CHAT_KEY];
                else metadata[CHAT_KEY] = previous;
            }
            throw error;
        }
        return true;
    });
    metaWrites = write;
    return write;
}

/** This chat's story title, or ''. */
export function getStoryTitle() {
    return cleanLine(api.ctx().chatMetadata?.[CHAT_KEY]?.title, WIZARD_LIMITS.title);
}

/** This chat's saved wizard draft. */
export function loadDraft(metadata = api.ctx().chatMetadata) {
    return normaliseWizardState(metadata?.[CHAT_KEY]?.wizard);
}

async function loadKnownEntries(book) {
    const found = [];
    try {
        const worldInfo = await import('../../../../world-info.js');
        const sorted = await worldInfo.getSortedEntries?.();
        if (Array.isArray(sorted)) found.push(...sorted);
    } catch (error) {
        console.warn('[Story Mode] The wizard could not list the active lorebooks', error);
    }
    if (book && !found.some((entry) => String(entry?.world ?? '') === book)) {
        try {
            const data = await api.ctx().loadWorldInfo?.(book);
            for (const entry of Object.values(data?.entries ?? {})) found.push({ ...entry, world: book });
        } catch (error) {
            console.warn('[Story Mode] The wizard could not open the chat lorebook', error);
        }
    }
    const seen = new Set();
    return found.filter((entry) => {
        const key = [String(entry?.world ?? ''), String(entry?.uid)].join('\u0000');
        if (!entry || seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

/** The chat as `planCommit` needs it. */
export async function collectExisting() {
    const context = api.ctx();
    const story = api.getStoryMeta();
    const settings = api.getSettings();
    const card = api.currentCharacter() ? api.getCardConfig() : null;
    const book = String(context.chatMetadata?.world_info ?? '').trim();
    const chat = Array.isArray(context.chat) ? context.chat : [];
    const firstIndex = chat.findIndex((message) => isManuscriptBlock(message));
    return {
        chatKey: api.chatKey(),
        title: getStoryTitle(),
        rules: card
            ? (String(card.instruction ?? '').trim()
                ? { target: 'card', text: card.instruction }
                : { target: 'card', text: settings.rules, fromGeneral: true })
            : { target: 'global', text: settings.rules },
        book,
        entries: await loadKnownEntries(book),
        cast: normaliseCast(api.getStudioMeta('cast')),
        outline: story.outline,
        beats: story.beats,
        chatLength: chat.length,
        firstIndex: firstIndex >= 0 ? firstIndex : 0,
        manuscriptEmpty: firstIndex < 0,
    };
}

/** The writer's own block at the end of the manuscript, saved before it is drawn. */
async function appendPassage(text, chatKey) {
    const context = api.ctx();
    if (api.chatKey() !== chatKey) throw new Error('The chat changed. The opening passage was not added.');
    if (api.isBusy()) throw new Error('Wait for the current reply to finish, then add the opening passage.');
    const chat = context.chat;
    if (!Array.isArray(chat)) throw new Error('Open a chat first.');
    const message = {
        name: context.name1 || 'You',
        is_user: true,
        is_system: false,
        send_date: new Date().toISOString(),
        mes: String(text),
        extra: {},
    };
    chat.push(message);
    const index = chat.length - 1;
    try {
        if (await context.saveChat({ throwOnError: true }) !== true) throw new Error('The opening passage could not be saved.');
    } catch (error) {
        if (chat[index] === message) chat.splice(index, 1);
        throw error;
    }
    if (api.chatKey() === chatKey && context.chat === chat) context.addOneMessage?.(message);
    return index;
}

/** The host calls `applyCommit` uses, bound to one chat. */
export function defaultCommitDeps({ chatKey = api.chatKey(), metadata = api.ctx().chatMetadata } = {}) {
    return {
        assertChat() {
            if (api.chatKey() !== chatKey || api.ctx().chatMetadata !== metadata) {
                throw new Error('The chat changed. Nothing more was written.');
            }
        },
        saveTitle: (title) => saveStoryKeys({ title }, metadata),
        async writeRules({ target, text }) {
            if (target === 'card') {
                if (await api.setCardConfig({ instruction: text }) !== true) throw new Error('The card rules could not be saved.');
            } else {
                api.updateSettings({ rules: text });
            }
            if (api.isEnabled()) api.setRules();
        },
        async savePerson({ id = '', name, aliases = [], addition = '' }) {
            const cast = await import('./cast.js');
            const existing = (id && cast.findPerson(id)) || cast.readCast().people.find((person) => sameName(person, name));
            if (existing) {
                const role = mergeEntryContent(existing.role, addition);
                if (role === String(existing.role ?? '')) return 'kept';
                await cast.savePerson({ ...existing, role }, { id: existing.id });
                return 'updated';
            }
            await cast.savePerson({
                name: clipBytes(name, CAST_LIMITS.nameBytes),
                aliases: aliases.map((alias) => clipBytes(alias, CAST_LIMITS.aliasBytes)),
                role: addition,
                source: 'wizard',
            });
            return 'created';
        },
        loadWorldInfo: (book) => api.ctx().loadWorldInfo(book),
        createWorldInfoEntry: (book, data) => api.ctx().createWorldInfoEntry(book, data),
        saveWorldInfo: (book, data) => api.ctx().saveWorldInfo(book, data, true),
        appendPassage: (text) => appendPassage(text, chatKey),
        getStoryMeta: () => api.getStoryMeta(),
        updateStoryMeta: (patch) => api.updateStoryMeta(patch),
    };
}

// ---------------------------------------------------------------- dialog

let current = null;
const SAVE_DELAY = 800;

function field(labelText, control, hint = '') {
    const label = h('label', 'sbstory-wizard-field');
    label.append(h('span', 'sbstory-wizard-field-label', labelText), control);
    if (hint) label.append(h('small', 'sbstory-wizard-hint', hint));
    return label;
}

function bubble(from, text) {
    const node = h('div', `sbstory-wizard-bubble sbstory-wizard-bubble-${from}`);
    // The writer's own words stay as typed; the wizard's lines are interface text.
    if (from === 'writer' && text !== SKIPPED_TEXT) node.setAttribute('data-i18n-ignore', '');
    node.append(h('p', '', text));
    return node;
}

/**
 * Builds the wizard inside `root`. Returns `{ flush, dispose }`. `close()` closes the dialog.
 */
function mountWizard(root, { metadata, chatKey, options, close }) {
    let state = loadDraft(metadata);
    if (WIZARD_FIELDS.includes(options.field)) state = focusField(state, options.field);
    if (options.stage === 'preview') state.stage = 'preview';
    const answers = new Map(Object.entries(options.answers ?? {}).map(([field, text]) => [field, cleanBlock(text, WIZARD_LIMITS.answer)]));
    let busy = '';
    let controller = null;
    let disposed = false;
    let saveTimer = 0;
    let saveFailed = false;
    let status = '';
    let error = '';
    let plan = null;
    let planLoading = false;
    let planFailed = false;
    const editing = new Map();
    let offered = null;

    /** Puts a ready answer in the box once per field, and never over anything typed there. */
    const offerAnswer = (field) => {
        if (offered?.field === field) return;
        if (offered && answer.value === offered.text) answer.value = '';
        offered = { field, text: '' };
        const text = answers.get(field);
        if (!text || answer.value.trim()) return;
        answers.delete(field);
        answer.value = offered.text = text;
    };

    const progress = h('span', 'sbstory-wizard-progress', '', { 'aria-live': 'polite' });
    const head = h('div', 'sbstory-wizard-head');
    const titleWrap = h('div', 'sbstory-wizard-title');
    const heading = h('h3', '', 'Story Wizard', { id: 'sbstory-wizard-heading', tabindex: '-1' });
    titleWrap.append(h('i', 'fa-solid fa-wand-magic-sparkles', '', { 'aria-hidden': 'true' }), heading, progress);
    const closeButton = button('Close', { className: 'sbstory-wizard-close', title: 'Close the wizard. Your answers are kept for this chat.', onClick: () => close() });
    head.append(titleWrap, closeButton);

    const main = h('section', 'sbstory-wizard-main', '', { 'aria-label': 'Conversation' });
    const side = h('aside', 'sbstory-wizard-checklist', '', { 'aria-labelledby': 'sbstory-wizard-checklist-heading' });
    const body = h('div', 'sbstory-wizard-body');
    body.append(main, side);
    const statusLine = h('p', 'sbstory-wizard-status', '', { role: 'status', 'aria-live': 'polite' });
    root.replaceChildren(head, body, statusLine);

    const log = h('div', 'sbstory-wizard-log', '', { role: 'log', 'aria-label': 'Wizard conversation' });
    const answer = h('textarea', 'text_pole sbstory-wizard-input', '', { rows: 3, maxlength: WIZARD_LIMITS.answer, 'aria-label': 'Your answer' });
    answer.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing) {
            event.preventDefault();
            event.stopPropagation();
            submitAnswer();
        }
    });
    const hint = h('small', 'sbstory-wizard-hint');
    const answerActions = h('div', 'sbstory-wizard-actions');
    const askPanel = h('div', 'sbstory-wizard-ask');
    askPanel.append(log, answer, hint, answerActions);

    function setStatus(text, isError = false) {
        status = isError ? '' : text;
        error = isError ? text : '';
        statusLine.textContent = error || status;
        statusLine.classList.toggle('is-error', Boolean(error));
    }

    function update(next, { save = true } = {}) {
        state = next;
        if (save) scheduleSave();
        render();
    }

    function scheduleSave() {
        window.clearTimeout(saveTimer);
        saveTimer = window.setTimeout(() => void flush(), SAVE_DELAY);
    }

    async function flush() {
        window.clearTimeout(saveTimer);
        saveTimer = 0;
        try {
            await saveStoryKeys({ wizard: serialiseDraft({ ...state, updatedAt: Date.now() }) }, metadata);
            saveFailed = false;
        } catch (failure) {
            console.warn('[Story Mode] The wizard draft was not saved', failure);
            if (!saveFailed && !disposed) setStatus('Your wizard answers could not be saved to this chat. They stay here while the wizard is open.', true);
            saveFailed = true;
        }
    }

    // ---------------------------------------------------------------- actions

    function submitAnswer() {
        const question = nextQuestion(state);
        if (!question || busy) return;
        const text = answer.value.trim();
        if (!text) {
            setStatus('Write an answer, or press Skip.', true);
            answer.focus();
            return;
        }
        const next = applyAnswer(state, question.field, text);
        answer.value = '';
        setStatus(isFieldDone(question.field, next.checklist[question.field])
            ? ''
            : 'Saved as a note. Press Suggest one on that item to shape it, or edit it by hand.');
        update(next);
        answer.focus();
    }

    function skip() {
        const question = nextQuestion(state);
        if (!question || busy) return;
        answer.value = '';
        setStatus('');
        update(skipField(state, question.field));
        answer.focus();
    }

    async function generate(target, note = '') {
        if (busy) return;
        busy = target;
        controller = new AbortController();
        setStatus(target === 'opening' ? 'Drafting the opening passage\u2026' : 'Asking the model\u2026');
        render();
        try {
            const value = await requestField(target, state, { note, signal: controller.signal });
            if (disposed) return;
            if (target === 'opening') {
                state = { ...normaliseWizardState(state), opening: value, writeOpening: true };
            } else {
                state = setFieldValue(state, target, value);
            }
            state.log = pushLog(state, 'wizard', DRAFTED[target]);
            plan = null;
            setStatus('');
            scheduleSave();
        } catch (failure) {
            if (!disposed && failure?.name !== 'AbortError') setStatus(failure?.message || 'The model could not finish. Try again.', true);
        } finally {
            busy = '';
            controller = null;
            if (!disposed) render();
        }
    }

    function stop() {
        controller?.abort();
        setStatus('Stopped.');
    }

    function startEdit(target) {
        editing.set(target, formatField(target, state.checklist[target]));
        render();
        root.querySelector(`[data-sbstory-wizard-editor="${target}"]`)?.focus();
    }

    function saveEdit(target, text) {
        editing.delete(target);
        if (!text.trim()) {
            update(setFieldValue(state, target, target === 'characters' ? [] : target === 'outline' ? { chapters: [], beats: [] } : ''));
            setStatus('');
            return;
        }
        const parsed = parseFieldReply(target, text, { loose: true });
        if (!parsed.ok) {
            editing.set(target, text);
            setStatus(parsed.error, true);
            render();
            return;
        }
        plan = null;
        setStatus('');
        update(setFieldValue(state, target, parsed.value));
    }

    async function openPreview() {
        state = { ...normaliseWizardState(state), stage: 'preview' };
        planFailed = false;
        plan = null;
        scheduleSave();
        await refreshPlan();
    }

    async function refreshPlan() {
        if (planLoading) return;
        planLoading = true;
        render();
        try {
            plan = planCommit(state, await collectExisting());
            planFailed = false;
        } catch (failure) {
            console.warn('[Story Mode] The wizard preview did not load', failure);
            plan = null;
            planFailed = true;
            setStatus('The preview could not read this chat. Go back to the questions and open the preview again.', true);
        } finally {
            planLoading = false;
            if (!disposed) render();
        }
    }

    async function commit() {
        if (busy) return;
        if (api.chatKey() !== chatKey || api.ctx().chatMetadata !== metadata) {
            setStatus('This wizard belongs to another chat. Close it and open it again from this chat.', true);
            return;
        }
        if (api.isBusy()) {
            setStatus('Wait for the current reply to finish, then commit.', true);
            return;
        }
        busy = 'commit';
        setStatus('Writing the story setup\u2026');
        render();
        let result = null;
        try {
            const fresh = planCommit(state, await collectExisting());
            result = await applyCommit(fresh, defaultCommitDeps({ chatKey, metadata }));
            state = { ...normaliseWizardState(state), committedAt: Date.now() };
            await flush();
            const summary = summariseCommit(result);
            api.toast(result.errors.length ? 'warning' : 'success', summary);
            try {
                options.onCommitted?.(result);
            } catch (failure) {
                console.warn('[Story Mode] The wizard commit hook failed', failure);
            }
            if (!result.errors.length) {
                busy = '';
                close(result);
                return;
            }
            setStatus(summary, true);
            plan = planCommit(state, await collectExisting());
        } catch (failure) {
            console.error('[Story Mode] The wizard commit failed', failure);
            setStatus(failure?.message || 'The story setup could not be written.', true);
        } finally {
            busy = '';
            if (!disposed) render();
        }
    }

    async function startOver() {
        const context = api.ctx();
        const confirmed = typeof context.callGenericPopup === 'function'
            ? await context.callGenericPopup('Clear the wizard\'s answers and checklist for this chat? Anything already committed stays in the story.', context.POPUP_TYPE?.CONFIRM ?? 2)
            : true;
        if (!confirmed || disposed) return;
        editing.clear();
        plan = null;
        setStatus('');
        update(emptyWizardState());
    }

    // ---------------------------------------------------------------- drawing

    function renderAsk() {
        const question = nextQuestion(state);
        log.replaceChildren();
        if (!state.log.length) {
            log.append(bubble('wizard', 'Let\'s set up your story. I will ask about five things; answer in your own words, skip anything, and fix any item in the checklist later.'));
        }
        for (const line of state.log) log.append(bubble(line.from, line.text));
        answerActions.replaceChildren();
        if (question) {
            const ask = bubble('wizard', question.question);
            ask.classList.add('sbstory-wizard-bubble-current');
            ask.prepend(h('span', 'sbstory-wizard-step', `${question.step} of ${question.total}`));
            log.append(ask);
            answer.hidden = false;
            answer.placeholder = question.placeholder;
            offerAnswer(question.field);
            answer.disabled = Boolean(busy);
            hint.hidden = false;
            hint.textContent = question.hint;
            answerActions.append(
                button('Skip', { className: 'sbstory-wizard-skip', disabled: Boolean(busy), title: 'Leave this empty for now. You can come back to it from the checklist.', onClick: skip }),
                button('Suggest one', { className: 'sbstory-wizard-suggest', disabled: Boolean(busy), title: 'Let the model draft this from your answers so far.', onClick: () => void generate(question.field, answer.value) }),
                button('Send answer', { className: 'sbstory-wizard-primary sbstory-wizard-send', disabled: Boolean(busy), title: 'Send your answer (Ctrl+Enter)', onClick: submitAnswer }),
            );
        } else {
            log.append(bubble('wizard', 'That covers the setup. Check the list, then open the preview to see exactly what will be written before you commit.'));
            answer.hidden = true;
            hint.hidden = true;
            answerActions.append(button('Preview and commit', { className: 'sbstory-wizard-primary sbstory-wizard-preview', disabled: Boolean(busy), onClick: () => void openPreview() }));
        }
        if (busy && busy !== 'commit') answerActions.append(button('Stop', { className: 'sbstory-wizard-stop', onClick: stop }));
        main.replaceChildren(askPanel);
        log.scrollTop = log.scrollHeight;
    }

    function renderPreview() {
        const panel = h('div', 'sbstory-wizard-preview-panel');
        panel.append(h('h4', 'sbstory-wizard-subhead', 'What will be written'));
        if (planLoading || !plan) {
            panel.append(h('p', 'sbstory-wizard-note', planLoading ? 'Reading this chat\'s outline, rules and Codex\u2026' : 'The preview is not ready.'));
        } else if (!plan.ops.length) {
            panel.append(h('p', 'sbstory-wizard-note', 'Nothing to write yet. Fill at least one item in the checklist.'));
        } else {
            const list = h('ul', 'sbstory-wizard-plan');
            for (const op of plan.ops) {
                const item = h('li', `sbstory-wizard-op sbstory-wizard-op-${op.action}`, '', { 'data-sbstory-op': op.type });
                item.append(h('span', 'sbstory-wizard-op-badge', op.action === 'create' ? 'New' : op.action === 'update' || op.action === 'append' ? 'Add' : op.action === 'skip' ? 'Later' : 'Kept'));
                item.append(h('span', 'sbstory-wizard-op-text', describeOp(op), { 'data-i18n-ignore': '' }));
                list.append(item);
            }
            panel.append(list);
            if (plan.laterChapters) {
                panel.append(h('p', 'sbstory-wizard-note', 'The later chapters stay in the wizard\'s outline. Add their headings when you reach them.'));
            }
            const rules = plan.ops.find((op) => op.type === 'rules' && op.needsConfirm);
            if (rules) {
                const box = h('input', 'sbstory-wizard-check', '', { type: 'checkbox' });
                box.checked = state.confirmGlobalRules;
                box.addEventListener('change', () => {
                    state = { ...normaliseWizardState(state), confirmGlobalRules: box.checked };
                    rules.confirmed = box.checked;
                    scheduleSave();
                });
                const label = h('label', 'sbstory-wizard-confirm');
                label.append(box, h('span', '', 'No character is open, so the setup goes into the general rules that every story uses. Tick to allow it; otherwise the rules are left alone.'));
                panel.append(label);
            }
        }

        const opening = h('div', 'sbstory-wizard-opening');
        opening.append(h('h4', 'sbstory-wizard-subhead', 'Opening passage (optional)'));
        const text = h('textarea', 'text_pole sbstory-wizard-opening-text', '', { rows: 6, maxlength: WIZARD_LIMITS.opening, placeholder: 'Draft an opening passage, or write your own here.', 'aria-label': 'Opening passage' });
        text.value = state.opening;
        // Typing only updates the draft; the plan is read again when the passage appears or goes.
        text.addEventListener('input', () => {
            const value = cleanBlock(text.value, WIZARD_LIMITS.opening);
            state = { ...normaliseWizardState(state), opening: value };
            if (!value) {
                state.writeOpening = false;
                check.checked = false;
            }
            check.disabled = !value || Boolean(busy);
            scheduleSave();
        });
        text.addEventListener('change', () => {
            const planned = Boolean(plan?.ops.some((op) => op.type === 'opening'));
            if (planned !== Boolean(state.writeOpening && state.opening)) void refreshPlan();
        });
        const check = h('input', 'sbstory-wizard-check', '', { type: 'checkbox' });
        check.checked = state.writeOpening && Boolean(state.opening);
        check.disabled = !state.opening || Boolean(busy);
        check.addEventListener('change', () => {
            state = { ...normaliseWizardState(state), writeOpening: check.checked };
            scheduleSave();
            void refreshPlan();
        });
        const checkLabel = h('label', 'sbstory-wizard-confirm');
        checkLabel.append(check, h('span', '', 'Add this passage to the manuscript as your own block, with Chapter 1 above it.'));
        const openingActions = h('div', 'sbstory-wizard-actions');
        openingActions.append(button(state.opening ? 'Refine passage' : 'Draft opening passage', {
            className: 'sbstory-wizard-draft-opening',
            disabled: Boolean(busy),
            title: 'Uses the Prose Continuation connection.',
            onClick: () => void generate('opening'),
        }));
        if (busy === 'opening') openingActions.append(button('Stop', { className: 'sbstory-wizard-stop', onClick: stop }));
        opening.append(text, checkLabel, openingActions);

        const actions = h('div', 'sbstory-wizard-actions sbstory-wizard-commit-actions');
        actions.append(
            button('Back to questions', { className: 'sbstory-wizard-back', disabled: Boolean(busy), onClick: () => update({ ...normaliseWizardState(state), stage: 'ask' }) }),
            button('Commit', {
                className: 'sbstory-wizard-primary sbstory-wizard-commit',
                disabled: Boolean(busy) || planLoading || !plan?.ops.some((op) => op.action !== 'keep' && op.action !== 'skip'),
                title: 'Write everything listed above. Nothing existing is deleted.',
                onClick: () => void commit(),
            }),
        );
        main.replaceChildren(panel, opening, actions);
    }

    function renderChecklist() {
        const progressInfo = checklistProgress(state.checklist);
        progress.textContent = `${progressInfo.done} of ${progressInfo.total} ready`;
        const heading = h('h4', 'sbstory-wizard-subhead', 'Story Setup Checklist', { id: 'sbstory-wizard-checklist-heading' });
        const meter = h('div', 'sbstory-wizard-meter', '', { role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(progressInfo.total), 'aria-valuenow': String(progressInfo.done), 'aria-label': 'Setup progress' });
        meter.append(h('span', 'sbstory-wizard-meter-fill', '', { style: { width: `${progressInfo.percent}%` } }));
        const list = h('ol', 'sbstory-wizard-items');
        for (const target of WIZARD_FIELDS) {
            const done = progressInfo.fields[target];
            const skipped = state.skipped.includes(target);
            const item = h('li', 'sbstory-wizard-item', '', { 'data-sbstory-field': target, 'data-state': done ? 'done' : skipped ? 'skipped' : 'empty' });
            const mark = h('i', `sbstory-wizard-mark fa-solid ${done ? 'fa-circle-check' : 'fa-circle'}`, '', { 'aria-hidden': 'true' });
            const text = h('div', 'sbstory-wizard-item-text');
            text.append(h('strong', 'sbstory-wizard-item-label', FIELD_LABELS[target]));
            text.append(h('span', 'sbstory-wizard-sr', done ? 'Done' : skipped ? 'Skipped' : 'Empty'));
            if (done) text.append(h('p', 'sbstory-wizard-item-preview', fieldPreview(target, state.checklist[target]), { 'data-i18n-ignore': '' }));
            else text.append(h('p', 'sbstory-wizard-item-empty', skipped && state.answers[target] ? 'Noted. Press Suggest one to shape it.' : EMPTY_PREVIEW[target]));
            const actions = h('div', 'sbstory-wizard-item-actions');
            const generating = busy === target;
            actions.append(button(done ? 'Refine' : 'Suggest one', {
                className: 'sbstory-wizard-generate',
                disabled: Boolean(busy),
                title: done ? 'Ask the model to improve this item.' : 'Ask the model to draft this item from your answers.',
                onClick: () => void generate(target),
            }));
            if (generating) actions.append(button('Stop', { className: 'sbstory-wizard-stop', onClick: stop }));
            actions.append(button('Edit', { className: 'sbstory-wizard-edit', disabled: Boolean(busy), title: 'Edit this item by hand.', onClick: () => startEdit(target) }));
            if (!done && state.stage === 'ask' && nextQuestion(state)?.field !== target) {
                actions.append(button('Ask', { className: 'sbstory-wizard-ask-again', disabled: Boolean(busy), title: 'Answer this question now.', onClick: () => update(focusField(state, target)) }));
            }
            item.append(mark, text, actions);
            if (editing.has(target)) item.append(editor(target));
            list.append(item);
        }
        const footer = h('div', 'sbstory-wizard-actions sbstory-wizard-checklist-actions');
        footer.append(button('Start over', { className: 'sbstory-wizard-reset', disabled: Boolean(busy), title: 'Clear the wizard for this chat. Committed changes stay.', onClick: () => void startOver() }));
        if (state.stage === 'ask' && progressInfo.done > 0) {
            footer.append(button('Preview', { className: 'sbstory-wizard-open-preview', disabled: Boolean(busy), title: 'See what will be written before committing.', onClick: () => void openPreview() }));
        }
        side.replaceChildren(heading, meter, list, footer);
    }

    function editor(target) {
        const wrap = h('div', 'sbstory-wizard-editor');
        const multiline = target !== 'title';
        const control = h(multiline ? 'textarea' : 'input', 'text_pole sbstory-wizard-editor-input', '', {
            'data-sbstory-wizard-editor': target,
            maxlength: target === 'title' ? WIZARD_LIMITS.title : 6000,
            rows: multiline ? 5 : null,
            type: multiline ? null : 'text',
            'aria-label': FIELD_LABELS[target],
        });
        control.value = editing.get(target) ?? '';
        control.addEventListener('input', () => editing.set(target, control.value));
        const formatHint = target === 'characters'
            ? 'One character per line: Name: description. Extra names go in brackets: Mira Vale [Mira, the Captain]: description.'
            : target === 'outline'
                ? 'Lines such as Chapter 1: Title, then - a scene, and Beat: what happens first.'
                : '';
        const actions = h('div', 'sbstory-wizard-actions');
        actions.append(
            button('Save', { className: 'sbstory-wizard-primary sbstory-wizard-save', onClick: () => saveEdit(target, control.value) }),
            button('Cancel', { className: 'sbstory-wizard-cancel', onClick: () => { editing.delete(target); setStatus(''); render(); } }),
        );
        wrap.append(field('Edit', control, formatHint), actions);
        return wrap;
    }

    function render() {
        if (disposed) return;
        root.dataset.sbstoryStage = state.stage;
        root.toggleAttribute('aria-busy', Boolean(busy) || planLoading);
        if (state.stage === 'preview') renderPreview();
        else renderAsk();
        renderChecklist();
        // A change made while previewing (an edit, a draft) clears the plan; read it again once.
        if (state.stage === 'preview' && !plan && !planLoading && !planFailed) void refreshPlan();
    }

    render();
    // The host popup focuses [autofocus] when it opens: the answer box with a mouse, the heading on
    // touch screens so the keyboard does not cover the conversation before the writer reads it.
    const finePointer = globalThis.matchMedia?.('(pointer: fine)')?.matches === true;
    (state.stage === 'ask' && finePointer && !answer.hidden ? answer : heading).setAttribute('autofocus', '');

    return {
        flush,
        dispose() {
            disposed = true;
            controller?.abort();
            if (saveTimer) void flush();
        },
    };
}

/**
 * Opens the Story Wizard for the open chat in a host popup. `options`:
 * - `field`: ask this field first ('title', 'premise', 'tone', 'characters' or 'outline');
 * - `stage`: 'preview' to open on the preview;
 * - `answers`: text to put in the answer box for a field, for the writer to check and send;
 * - `onCommitted(result)`: runs after a Commit with the counts from `applyCommit`.
 * Resolves to `{ close, done }`, where `done` settles when the dialog closes (with the commit result
 * or null), or to null when no chat is open. A second call while open returns the open dialog.
 */
export async function openStoryWizard(options = {}) {
    if (current) return current.handle;
    const context = api.ctx();
    if (!api.hasChat() || !context.chatMetadata) {
        api.toast('info', 'Open a chat to set up a story.');
        return null;
    }
    if (typeof context.Popup !== 'function') {
        api.toast('error', 'The Story Wizard needs the app\'s dialogs, which did not load.');
        return null;
    }
    const metadata = context.chatMetadata;
    const chatKey = api.chatKey();
    const root = h('div', 'sbstory-wizard');
    let popup = null;
    let outcome = null;
    const close = (result = null) => {
        outcome = result;
        void popup?.completeCancelled();
    };
    const view = mountWizard(root, { metadata, chatKey, options: options ?? {}, close });
    popup = new context.Popup(root, context.POPUP_TYPE.DISPLAY, '', {
        large: true,
        leftAlign: true,
        animation: 'fast',
        onClosing: async () => {
            await view.flush();
            return true;
        },
    });
    popup.dlg.id = 'sbstory-wizard-dialog';
    popup.dlg.classList.add('sbstory-wizard-dialog');
    popup.dlg.setAttribute('aria-labelledby', 'sbstory-wizard-heading');
    if (popup.closeButton) popup.closeButton.style.display = 'none';
    const done = popup.show().then(() => outcome).finally(() => {
        view.dispose();
        if (current?.popup === popup) current = null;
    });
    const handle = { close: () => close(null), done };
    current = { popup, handle };
    return handle;
}

/** Closes the open wizard, if any (for chat changes). */
export function closeStoryWizard() {
    current?.handle.close();
}
