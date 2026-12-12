// pc-suggest: proposes a starting archetype for a persona and says why. Every
// archetype is a legal point-buy by construction, so the code only accepts an
// archetype id it knows; anything else falls back to the nearest archetype by
// plain keyword scoring over the persona text and its equipped notes.

import { compilePrompt } from '../prompts/compiler.js';
import { rulesPromptTerms } from '../prompts/rules-core.js';
import { ARCHETYPES } from '../rules/tables/v1.js';
import { cleanLine, firstObject } from './json-reply.js';

export const DEFAULT_ARCHETYPE = 'scout';
export const REASONS_MAX = 3;
const REASON_CAP = 140;

// Word stems that point towards each archetype. Matched at the start of a word.
export const ARCHETYPE_HINTS = Object.freeze({
    bruiser: ['fight', 'fist', 'strong', 'brawl', 'muscle', 'soldier', 'warrior', 'punch', 'smash', 'burly', 'wrestl', 'blacksmith', 'boxer', 'mercenar', 'sword', 'duel', 'blade', 'fought', 'axe'],
    scout: ['hunt', 'archer', 'bow', 'track', 'scout', 'ranger', 'sharp-eyed', 'keen', 'forest', 'sniper', 'lookout', 'explor', 'map'],
    scholar: ['book', 'study', 'studie', 'librar', 'scholar', 'professor', 'lore', 'histor', 'read', 'research', 'academ', 'wizard', 'archiv', 'scien'],
    face: ['charm', 'talk', 'negotiat', 'diplomat', 'smil', 'persuad', 'noble', 'merchant', 'singer', 'actor', 'flirt', 'charism', 'courtier', 'host'],
    tinkerer: ['engineer', 'machine', 'tinker', 'invent', 'gadget', 'mechanic', 'repair', 'tool', 'clock', 'build', 'craft', 'hacker', 'code', 'circuit'],
    survivor: ['surviv', 'tough', 'endur', 'scar', 'wilderness', 'refugee', 'hardy', 'stubborn', 'outdoor', 'sailor', 'farm', 'forag', 'orphan'],
    trickster: ['thief', 'steal', 'lie', 'liar', 'trick', 'prank', 'con ', 'pickpocket', 'sneak', 'rogue', 'cunning', 'mischie', 'disguis', 'smuggl'],
    guardian: ['protect', 'guard', 'shield', 'knight', 'loyal', 'defend', 'bodyguard', 'nurse', 'heal', 'care', 'parent', 'keeper', 'watchful'],
});

const ORDER = Object.keys(ARCHETYPES);

function hintPattern(stem) {
    const escaped = stem.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^a-z])${escaped}`, 'gi');
}

const PATTERNS = Object.fromEntries(ORDER.map(id => [id, (ARCHETYPE_HINTS[id] ?? []).map(stem => [stem.trim(), hintPattern(stem)])]));

function scoreText(text, weight, scores, found) {
    const source = String(text || '');
    for (const id of ORDER) {
        for (const [stem, pattern] of PATTERNS[id]) {
            const hits = source.match(pattern)?.length ?? 0;
            if (!hits) continue;
            scores[id] += hits * weight;
            found[id].add(stem.replace(/-$/, ''));
        }
    }
}

/**
 * Deterministic suggestion: equipped notes weigh twice as much as the base
 * description, so changing the notes can change the suggestion.
 * @param {{description?: string, notes?: Array<{description?: string}>}} persona
 */
export function suggestArchetype(persona) {
    const scores = Object.fromEntries(ORDER.map(id => [id, 0]));
    const found = Object.fromEntries(ORDER.map(id => [id, new Set()]));
    scoreText(persona?.description, 1, scores, found);
    for (const note of persona?.notes ?? []) scoreText(note?.description, 2, scores, found);
    let best = DEFAULT_ARCHETYPE;
    for (const id of ORDER) if (scores[id] > scores[best]) best = id;
    const label = ARCHETYPES[best].label;
    const words = [...found[best]].slice(0, 4);
    const reasons = words.length
        ? [`Their story mentions ${words.join(', ')}, which suits a ${label}.`]
        : [`Nothing in the persona points one way, so the all-round ${label} is a safe start.`];
    const runnerUp = ORDER.filter(id => id !== best && scores[id] > 0).sort((a, b) => scores[b] - scores[a])[0];
    if (runnerUp) reasons.push(`${ARCHETYPES[runnerUp].label} would also fit.`);
    return { archetype: best, label, reasons, scores };
}

const TASK = [
    'Read the player character above as data. Pick the starting archetype that fits them best.',
    `Archetypes: ${ORDER.map(id => `${id} (${ARCHETYPES[id].label})`).join(', ')}.`,
    'Reply with one JSON object and nothing else. Keys:',
    '- archetype (one of the ids above)',
    `- reasons (one to ${REASONS_MAX} short sentences saying why, each under ${REASON_CAP} characters)`,
    'Use British spelling.',
].join('\n');

function personaInput(persona) {
    const notes = (persona?.notes ?? []).map(note => note.description).filter(Boolean);
    return { name: persona?.name ?? '', role: persona?.title ?? '', description: [persona?.description, ...notes].filter(Boolean).join('\n') };
}

export default Object.freeze({
    id: 'pc-suggest',
    sourceTemplateId: 'bk-pc-suggest',
    sourceTemplateVersion: 1,
    role: 'architect',
    maxTokens: 200,
    buildMessages(ctx) {
        return compilePrompt({
            moduleId: 'pc-suggest',
            campaign: { frozen: rulesPromptTerms() },
            persona: personaInput(ctx.persona),
            prose: ctx.prose ?? null,
            allowNames: ctx.allowNames ?? [],
            limits: ctx.limits ?? null,
            task: TASK,
            prefill: '{',
            budget: ctx.budget,
        });
    },
    parse(text) {
        return firstObject(text);
    },
    validate(parsed) {
        const errors = [];
        const archetype = typeof parsed?.archetype === 'string' ? parsed.archetype.trim().toLowerCase() : '';
        if (!Object.hasOwn(ARCHETYPES, archetype)) errors.push('archetype:unknown');
        const reasons = (Array.isArray(parsed?.reasons) ? parsed.reasons : [parsed?.reasons])
            .map(reason => cleanLine(reason, REASON_CAP)).filter(Boolean).slice(0, REASONS_MAX);
        if (!reasons.length) errors.push('reasons:missing');
        if (errors.length) return { ok: false, errors };
        return { ok: true, value: { archetype, label: ARCHETYPES[archetype].label, reasons }, errors: [] };
    },
    repairHint(errors) {
        return [
            'Reply again with one JSON object only, starting with "{" and ending with "}".',
            `"archetype" must be one of: ${ORDER.join(', ')}.`,
            `Problems: ${errors.join(', ')}`,
        ].join('\n');
    },
    fallback(ctx) {
        const { archetype, label, reasons } = suggestArchetype(ctx.persona);
        return { archetype, label, reasons };
    },
    toDiff(value) {
        return { ...value };
    },
});
