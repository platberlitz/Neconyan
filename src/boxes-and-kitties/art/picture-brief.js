import crypto from 'node:crypto';

import { DRAFT_COMPLETE_MAX_CHARS, LOOK_MAX_CHARS } from './prompt-fit.js';
import { visiblePictureWords } from './picture-words.js';

// What the Picture prompts model is told about one picture, and how its
// answer is joined to the looks already settled for the people in it.

const REMEMBERED_LOOKS_MAX = 200;
const remembered = new Map();

const flat = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max).trim();

/** Changes when a person's name or appearance notes change, so an old look is never kept for new notes. */
export function lookKey(name, source) {
    return crypto.createHash('sha256').update(`${flat(name, 80).toLowerCase()}\n${source ?? ''}`).digest('hex').slice(0, 24);
}

/** Keeps a look written for a review, whose approved prompt is sent without asking the model again. */
export function rememberLooks(root, looks = []) {
    for (const look of looks) {
        const id = `${root}|${look.key}`;
        remembered.delete(id);
        remembered.set(id, look.text);
        if (remembered.size > REMEMBERED_LOOKS_MAX) remembered.delete(remembered.keys().next().value);
    }
}

/** The newest look saved with a picture for exactly these notes, or ''. */
export function savedLook(root, key, items = []) {
    let found = null;
    for (const item of items) {
        const look = (Array.isArray(item?.looks) ? item.looks : []).find(entry => entry?.key === key && entry.text);
        if (look && (!found || String(item.createdAt ?? '') >= found.at)) found = { at: String(item.createdAt ?? ''), text: look.text };
    }
    return flat(found?.text || remembered.get(`${root}|${key}`), LOOK_MAX_CHARS);
}

/**
 * The player's own choice of prompt style in Quick Image Gen. 'tags' is also
 * its untouched default, so it only counts once prompt writing is on there.
 */
export function promptStyle(settings) {
    const style = settings?.llmPromptStyle;
    const custom = flat(String(settings?.llmCustomInstruction ?? '').replace(/\{\{[^}]*\}\}/g, ' '), 600);
    if (style === 'custom' && custom) return { kind: 'custom', text: custom };
    if (style === 'natural') return { kind: 'natural' };
    if (style === 'tags' && settings?.useLLMPrompt === true) return { kind: 'tags' };
    return null;
}

/** Room for the written words once the look, the cues and the fixed rules are added. */
export function writtenMaxChars(limit) {
    return limit > 0 ? Math.max(400, Math.min(DRAFT_COMPLETE_MAX_CHARS, limit - 2400)) : DRAFT_COMPLETE_MAX_CHARS;
}

/** Joins a reply to the settled looks: { positive, negative, expressions, look, looks }. */
export function draftFrom(brief, value) {
    const looks = (brief.people ?? []).map(person => {
        const text = visiblePictureWords(person.saved || value.looks?.[person.name], brief.names);
        return { name: person.name, key: person.key, text: text || visiblePictureWords(flat(person.source, LOOK_MAX_CHARS), brief.names), written: Boolean(text) };
    });
    return {
        positive: value.prompt,
        negative: value.negative ?? '',
        expressions: value.expressions ?? {},
        look: looks[0]?.text ?? '',
        looks,
    };
}

export const looksToKeep = draft => (draft.looks ?? []).filter(look => look.written).map(({ name, key, text }) => ({ name, key, text }));
