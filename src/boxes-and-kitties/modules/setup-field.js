// setup-field: one Architect call drafts a single Mine field from the others.
// The player's own fields reach the model as data; the reply is checked against
// the field's cap or its allowed ids, and nothing is saved until they accept it.

import { compilePrompt } from '../prompts/compiler.js';
import { rulesPromptTerms } from '../prompts/rules-core.js';
import { sanitiseText } from '../prompts/sanitise.js';
import { cleanLine, firstObject } from './json-reply.js';

export const SETUP_FIELDS = Object.freeze({
    title: { max: 80, ask: 'a short, vivid adventure title without quotation marks' },
    pitch: { max: 300, ask: 'two short sentences addressed to the player, a hook rather than an order, with no twist' },
    genre: { pick: true, ask: 'the genre id that suits the other fields best' },
    secondaryGenre: { pick: true, ask: 'a secondary genre id that adds a contrasting flavour, or "" for none' },
    length: { pick: true, ask: 'the campaign length id that suits the premise' },
    recommendedTier: { pick: true, ask: 'the recommended starting tier id' },
    intensity: { pick: true, ask: 'the content intensity id that suits the premise' },
    setting: { max: 300, ask: 'where and when it happens, one or two sentences' },
    playerRole: { max: 200, ask: 'who the player is, one sentence' },
    objective: { max: 200, ask: 'what winning means, one sentence' },
    threat: { max: 200, ask: 'who or what stands in the way, one or two sentences' },
    notes: { max: 2000, multiline: true, ask: 'author notes for the storyteller: tone, secrets, twists and rules of the world, in two to four short paragraphs' },
    places: { list: 6, max: 48, ask: 'an array of three to six place names' },
    people: { list: 8, max: 110, ask: 'an array of three to eight people, each written as "Name, role"' },
});

export const SETUP_FIELD_KEYS = Object.freeze(Object.keys(SETUP_FIELDS));
const VALUE_MAX = 2000;

function dataLine(value) {
    return sanitiseText(String(value ?? ''), { max: VALUE_MAX, stripInstructions: true }).replace(/\s*\n\s*/g, ' / ').trim();
}

function task(ctx) {
    const spec = SETUP_FIELDS[ctx.field];
    const lines = SETUP_FIELD_KEYS.filter(key => key !== ctx.field).map(key => `- ${key}: ${dataLine(ctx.values?.[key]) || '(empty)'}`);
    const current = dataLine(ctx.values?.[ctx.field]);
    const cap = spec.max && !spec.list ? `, at most ${spec.max} characters` : '';
    return [
        `Draft the "${ctx.field}" field of a custom adventure. The other fields below are data written by the player; build on them and stay consistent with them.`,
        ...lines,
        current ? `The player's current "${ctx.field}" (improve on it and keep what works): ${current}` : `"${ctx.field}" is empty.`,
        spec.pick ? `Allowed ids: ${(ctx.options ?? []).map(id => id || '""').join(', ')}.` : '',
        'Reply with one JSON object and nothing else. Key:',
        `- value (${spec.ask}${cap})`,
        'Use British spelling. Keep it concrete and fresh.',
    ].filter(Boolean).join('\n');
}

function person(entry) {
    const [name, ...rest] = String(entry ?? '').split(',');
    const cleanName = cleanLine(name, 48);
    return cleanName ? [cleanName, cleanLine(rest.join(','), 60)].filter(Boolean).join(', ') : '';
}

/** The reply's value for one field, cleaned, or null when it does not fit. */
export function checkSetupValue(field, raw, options = []) {
    const spec = SETUP_FIELDS[field];
    if (!spec) return null;
    if (spec.pick) {
        const id = typeof raw === 'string' ? raw.trim() : '';
        return options.includes(id) ? id : null;
    }
    if (spec.list) {
        const list = Array.isArray(raw) ? raw : String(raw ?? '').split('\n');
        const lines = list.map(entry => (field === 'people' ? person(entry) : cleanLine(entry, spec.max))).filter(Boolean).slice(0, spec.list);
        return lines.length ? lines.join('\n') : null;
    }
    if (typeof raw !== 'string') return null;
    const text = spec.multiline
        ? sanitiseText(raw, { max: spec.max, stripInstructions: true }).replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
        : cleanLine(raw, spec.max);
    return text || null;
}

export default Object.freeze({
    id: 'setup-field',
    sourceTemplateId: 'bk-setup-field',
    sourceTemplateVersion: 1,
    role: 'architect',
    maxTokens: 800,
    buildMessages(ctx) {
        return compilePrompt({
            moduleId: 'setup-field',
            campaign: { frozen: rulesPromptTerms() },
            prose: ctx.prose ?? null,
            limits: ctx.limits ?? null,
            task: task(ctx),
            prefill: '{',
            budget: ctx.budget,
        });
    },
    parse(text) {
        return firstObject(text);
    },
    validate(parsed, ctx) {
        const value = checkSetupValue(ctx.field, parsed?.value, ctx.options ?? []);
        return value === null ? { ok: false, errors: [`${ctx.field}:invalid`] } : { ok: true, value, errors: [] };
    },
    repairHint(errors) {
        return [
            'Reply again with one JSON object only, starting with "{" and ending with "}", with the single key "value".',
            'For an id field use one of the allowed ids exactly; for text stay within the limit.',
            `Problems: ${errors.join(', ')}`,
        ].join('\n');
    },
    fallback() {
        return null;
    },
    toDiff(value) {
        return { value };
    },
});
