// Authored worlds: a bundled scenario ships the words of its world, and code
// lays them over the same skeleton worldgen uses. Every part goes through the
// worldgen module checks and the stage 4 world checks, so a bundled world is
// held to the same rules as a generated one.

import { deepFreeze } from '../rules/canonical.js';
import { cleanLine } from '../modules/json-reply.js';
import {
    WORD_MODULES,
    worldCastModule,
    worldCoreModule,
} from '../modules/worldgen.js';
import { checkWorld } from './checks.js';
import { applyCast, applyCore, applyParts, skeletonOf, worldgenInput } from './run.js';
import { buildPuzzles } from './puzzles.js';
import {
    assembleWorld,
    stockAllies,
    stockBestiary,
    stockCast,
    stockContext,
    stockEncounters,
    stockFacts,
} from './stock.js';

export const AUTHORED_FACTS = 9;
export const AUTHORED_ENCOUNTERS = 3;

function checked(module, value, skeleton, errors) {
    const verdict = module.validate(value ?? {}, { skeleton });
    if (!verdict.ok) {
        errors.push(...verdict.errors.map(error => `${module.part}.${error}`));
        return null;
    }
    return verdict.value;
}

function authoredFacts(ctx, cast, lines, errors) {
    const stock = stockFacts(ctx, cast);
    if (!Array.isArray(lines) || lines.length !== AUTHORED_FACTS) {
        errors.push('facts:count');
        return stock;
    }
    return stock.map((fact, index) => {
        const text = cleanLine(lines[index], 200);
        if (!text) errors.push(`facts.${index}:text`);
        return { ...fact, text: text || fact.text };
    });
}

function authoredAllies(ctx, ally, errors) {
    const [stock] = stockAllies(ctx);
    const about = cleanLine(ally?.about, 200);
    if (!about) errors.push('ally:about');
    return [{ ...stock, about: about || stock.about }];
}

function authoredEncounters(ctx, locations, list, errors) {
    const stock = stockEncounters(ctx, locations);
    if (!Array.isArray(list) || list.length !== AUTHORED_ENCOUNTERS) {
        errors.push('encounters:count');
        return stock;
    }
    return stock.map((encounter, index) => {
        const title = cleanLine(list[index]?.title, 60);
        const prompt = cleanLine(list[index]?.prompt, 200);
        if (!title || !prompt) errors.push(`encounters.${index}:text`);
        return { ...encounter, title: title || encounter.title, prompt: prompt || encounter.prompt };
    });
}

/**
 * Lays authored words over the worldgen skeleton.
 * @param {object} input worldgenInput() fields: genreId, secondaryId, premise, title, pitch, seed, intensity, cover
 * @param {object} words {core, cast, places, loot, calamities, finale, endings, facts, ally, encounters, puzzles?}
 * @returns {{ok: boolean, errors: string[], dropped: string[], world: object|null}}
 */
export function authoredWorld(input, words) {
    const errors = [];
    const people = Array.isArray(words?.cast?.people) ? words.cast.people.map(person => person?.name) : [];
    const named = worldgenInput({
        ...input,
        seeds: {
            locations: Array.isArray(words?.core?.places) ? words.core.places : [],
            cast: [...people, words?.ally?.name].filter(name => typeof name === 'string'),
        },
    });
    const ctx = stockContext(named);
    const first = skeletonOf(ctx, stockCast(ctx));
    const core = checked(worldCoreModule, words?.core, first, errors);
    const castWords = checked(worldCastModule, words?.cast, first, errors);
    const cast = applyCast(stockCast(ctx), castWords);
    const skeleton = skeletonOf(ctx, cast);
    skeleton.acts = applyCore(skeleton.acts, core);
    const values = Object.fromEntries(WORD_MODULES.map(module => [module.part, checked(module, words?.[module.part], skeleton, errors)]));
    const parts = applyParts(skeleton, values);
    const encounters = authoredEncounters(ctx, parts.locations, words?.encounters, errors);
    const world = assembleWorld({
        core: { public: skeleton.public, digest: core?.digest ?? '', flags: skeleton.flags.list },
        cast,
        locations: parts.locations,
        acts: parts.acts,
        calamities: parts.calamities,
        finale: parts.finale,
        facts: authoredFacts(ctx, cast, words?.facts, errors),
        encounters,
        bestiary: stockBestiary(ctx, encounters),
        allies: authoredAllies(ctx, words?.ally, errors),
        endings: parts.endings,
    }, { source: 'bundled', stockUsed: [], madeBy: { kind: 'bundled' } });
    world.checks.inputHash = named.hash;
    if (words?.puzzles !== undefined) {
        // The scenario's own lead words, laid over the same puzzle shapes.
        const leads = buildPuzzles(world.sealed, { words: words.puzzles });
        errors.push(...leads.errors);
        world.sealed.puzzles = leads.puzzles;
    }
    const verdict = checkWorld(world);
    errors.push(...verdict.errors);
    if (errors.length) return { ok: false, errors, dropped: verdict.dropped, world: null };
    return { ok: true, errors: [], dropped: verdict.dropped, world: deepFreeze(verdict.world) };
}
