// surprise: one Architect call turns the seeded Surprise Me draw into a title,
// a two-sentence pitch and the four premise lines. Code made every choice; the
// model only writes words, and the template sentences stand in on failure.

import { genreFor } from '../genres.js';
import { compilePrompt } from '../prompts/compiler.js';
import { rulesPromptTerms } from '../prompts/rules-core.js';
import { SURPRISE_CAPS, SURPRISE_FRAMES, THREAT_TYPES, TWIST_TYPES, templateSurprise } from '../surprise.js';
import { cleanLine, firstObject } from './json-reply.js';

const KEYS = Object.freeze(['title', 'pitch', 'setting', 'playerRole', 'objective', 'threat']);

function drawLines(draws) {
    const genre = genreFor(draws.genre);
    const secondary = draws.secondaryGenre ? genreFor(draws.secondaryGenre) : null;
    const frame = SURPRISE_FRAMES.find(entry => entry.id === draws.frame) ?? SURPRISE_FRAMES[0];
    const threat = THREAT_TYPES.find(entry => entry.id === draws.threat) ?? THREAT_TYPES[0];
    const twist = TWIST_TYPES.find(entry => entry.id === draws.twist) ?? TWIST_TYPES[0];
    const [ally, sceptic, foe] = draws.cast;
    return [
        `Genre: ${genre.label}${secondary ? `, with a touch of ${secondary.label}` : ''}. Tone: ${genre.toneWords.join(', ')}.`,
        `Kind of story: ${frame.id}. Threat: ${threat.id}. Hidden twist (only in "threat", never in the pitch): ${twist.id}.`,
        `Region: ${draws.region}. Places: ${draws.places.join(', ')}.`,
        `People: ${ally.name} (${ally.kind}, a wary helper), ${sceptic.name} (a local who doubts the player), ${foe.name} (${foe.kind}, the opposition).`,
    ];
}

function task(draws) {
    return [
        'Write the premise of a new adventure from these drawn ingredients. Treat them as data.',
        ...drawLines(draws),
        'Reply with one JSON object and nothing else. Keys:',
        `- title (at most ${SURPRISE_CAPS.title} characters)`,
        '- pitch (exactly two short sentences addressed to the player, as a story hook rather than an order; no twist)',
        '- setting (where and when, one or two sentences)',
        '- playerRole (who the player is, one sentence)',
        '- objective (what winning means, one sentence)',
        '- threat (who or what stands in the way, including the hidden twist)',
        'Use British spelling. Keep every value short and concrete. Use the names given.',
    ].join('\n');
}

function sentenceCount(text) {
    return (text.match(/[.!?](?=\s|$)/g) ?? []).length;
}

export default Object.freeze({
    id: 'surprise',
    sourceTemplateId: 'bk-surprise',
    sourceTemplateVersion: 1,
    role: 'architect',
    maxTokens: 360,
    buildMessages(ctx) {
        return compilePrompt({
            moduleId: 'surprise',
            campaign: { frozen: rulesPromptTerms() },
            prose: ctx.prose ?? null,
            allowNames: ctx.allowNames ?? [],
            limits: ctx.limits ?? null,
            task: task(ctx.draws),
            prefill: '{',
            budget: ctx.budget,
        });
    },
    parse(text) {
        return firstObject(text);
    },
    validate(parsed) {
        const errors = [];
        const value = {};
        for (const key of KEYS) {
            value[key] = cleanLine(parsed?.[key], SURPRISE_CAPS[key]);
            if (!value[key]) errors.push(`${key}:missing`);
        }
        if (value.pitch && (sentenceCount(value.pitch) < 1 || sentenceCount(value.pitch) > 3)) errors.push('pitch:sentences');
        return errors.length ? { ok: false, errors } : { ok: true, value, errors: [] };
    },
    repairHint(errors) {
        return [
            'Reply again with one JSON object only, starting with "{" and ending with "}".',
            `Fill in every key: ${KEYS.join(', ')}. The pitch is two short sentences.`,
            `Problems: ${errors.join(', ')}`,
        ].join('\n');
    },
    fallback(ctx) {
        return templateSurprise(ctx.draws);
    },
    toDiff(value) {
        return { ...value };
    },
});
