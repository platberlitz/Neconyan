// surprise: one Architect call turns the seeded Surprise Me draw into a title,
// a two-sentence pitch and the four premise lines. Code made every choice; the
// model only writes words, and the template sentences stand in on failure.

import { genreFor } from '../genres.js';
import { OPEN_TABLE_ID } from '../rules/open-table.js';
import { compilePrompt } from '../prompts/compiler.js';
import { rulesPromptTerms } from '../prompts/rules-core.js';
import { SURPRISE_CAPS, SURPRISE_FRAMES, SURPRISE_PLACES, THREAT_TYPES, TWIST_TYPES, templateSurprise } from '../surprise.js';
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

// A typed brief: the model writes the premise from the player's own request,
// with the chosen main characters and attached lore as reference data.
function briefTask(brief, draws) {
    const lines = [
        'Write the premise of a new adventure from the player\'s brief below. The brief says what kind of world, fandom or premise they want; follow it closely, keeping canon names and places when it names an existing setting.',
        `Brief: ${brief.instructions}`,
    ];
    if (brief.genres?.length) lines.push(`Pick the rules genre that fits the brief best. Allowed ids: ${brief.genres.map(id => `${id} (${genreFor(id).label})`).join(', ')}.`);
    else if (draws.genre === OPEN_TABLE_ID) lines.push('This is the player\'s own world, with no genre or style pack: take every name, place and detail from the brief and its sources.');
    else lines.push(`Rules genre (already chosen): ${genreFor(draws.genre).label}. Bend it to the brief.`);
    if (brief.leads?.length) lines.push(`Main characters who travel with the player from the start (use these names): ${brief.leads.map(lead => lead.about ? `${lead.name} (${lead.about})` : lead.name).join('; ')}.`);
    if (brief.lore?.length) lines.push('Respect the attached lorebook notes (reference only).');
    if (brief.persona) lines.push('The player character and their Scenario Notes are above: the premise fits them and respects every note.');
    else if (brief.notes?.length) lines.push(`The player's Scenario Notes (respect every line):\n${brief.notes.map(note => `${note.name}: ${note.text}`).join('\n')}`);
    return [
        ...lines,
        'Reply with one JSON object and nothing else. Keys:',
        ...(brief.genres?.length ? ['- genre (one allowed id)'] : []),
        `- title (at most ${SURPRISE_CAPS.title} characters)`,
        '- pitch (two short sentences addressed to the player, as a story hook; no twist)',
        '- setting (where and when, one or two sentences)',
        '- playerRole (who the player is, one sentence)',
        '- objective (what winning means, one sentence)',
        '- threat (who or what stands in the way, including a hidden twist)',
        `- places (array of ${SURPRISE_PLACES} short place names from this world)`,
        '- locals (array of three {"name", "role"} people the player will meet; not the main characters)',
        'Use British spelling. Keep every value short and concrete.',
    ].join('\n');
}

function briefValue(parsed, ctx, value, errors) {
    const genres = ctx.brief.genres ?? [];
    if (genres.length) {
        value.genre = genres.includes(parsed?.genre) ? parsed.genre : null;
        if (!value.genre) errors.push('genre:invalid');
    }
    const places = Array.isArray(parsed?.places) ? parsed.places.map(place => cleanLine(place, 48)).filter(Boolean).slice(0, SURPRISE_PLACES) : [];
    if (places.length < 3) errors.push('places:count');
    value.places = places;
    const locals = Array.isArray(parsed?.locals) ? parsed.locals.slice(0, 3).map(person => ({
        name: cleanLine(person?.name, 48),
        role: cleanLine(person?.role, 60) || 'local',
        disposition: 'neutral',
    })).filter(person => person.name) : [];
    if (!locals.length) errors.push('locals:count');
    value.locals = locals;
    value.notes = `Player brief: ${ctx.brief.instructions}`.slice(0, 2000);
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
            persona: ctx.brief?.persona ?? null,
            evidence: ctx.brief?.lore?.length ? { lore: ctx.brief.lore } : null,
            limits: ctx.limits ?? null,
            task: ctx.brief ? briefTask(ctx.brief, ctx.draws) : task(ctx.draws),
            prefill: '{',
            budget: ctx.budget,
        });
    },
    parse(text) {
        return firstObject(text);
    },
    validate(parsed, ctx) {
        const errors = [];
        const value = {};
        for (const key of KEYS) {
            value[key] = cleanLine(parsed?.[key], SURPRISE_CAPS[key]);
            if (!value[key]) errors.push(`${key}:missing`);
        }
        if (value.pitch && (sentenceCount(value.pitch) < 1 || sentenceCount(value.pitch) > 3)) errors.push('pitch:sentences');
        if (ctx?.brief) briefValue(parsed, ctx, value, errors);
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
        // A typed brief never falls back silently: the player sees the error.
        return ctx.brief ? null : templateSurprise(ctx.draws);
    },
    toDiff(value) {
        return { ...value };
    },
});
