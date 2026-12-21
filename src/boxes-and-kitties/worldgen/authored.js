// Authored worlds: a bundled scenario ships the words of its world, and code
// lays them over the same skeleton worldgen uses. Every part goes through the
// worldgen module checks and the stage 4 world checks, so a bundled world is
// held to the same rules as a generated one. Campaign builds use the same
// path: they may also name each battle's foes and describe the bestiary, and
// a build for the player's own world (the Open Table rules kit) never takes
// stock allies, facts or leads.

import { deepFreeze } from '../rules/canonical.js';
import { OPEN_TABLE_ID } from '../rules/open-table.js';
import { cleanLine } from '../modules/json-reply.js';
import {
    WORD_MODULES,
    worldBestiaryModule,
    worldCastModule,
    worldCoreModule,
    worldEncountersModule,
} from '../modules/worldgen.js';
import { TEXT_CAPS, checkWorld } from './checks.js';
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

function checked(module, value, skeleton, errors, extra = {}) {
    const verdict = module.validate(value ?? {}, { skeleton, ...extra });
    if (!verdict.ok) {
        errors.push(...verdict.errors.map(error => `${module.part}.${error}`));
        return null;
    }
    return verdict.value;
}

/** Battle words as the numbered rows the worldgen line modules check. */
function checkedRows(module, list, count, row, skeleton, errors) {
    if (!Array.isArray(list) || list.length !== count) {
        errors.push(`${module.part}:count`);
        return null;
    }
    return checked(module, new Map(list.map((entry, index) => [index + 1, row(entry, index)])), skeleton, errors);
}

function foeLine(entry, index, errors) {
    const foes = Array.isArray(entry?.foes) ? entry.foes : [];
    if (foes.some(name => typeof name !== 'string' || name.includes(','))) errors.push(`encounters.${index}:foes`);
    return { title: entry?.title, prompt: entry?.prompt, foes: foes.join(', ') };
}

function tagLine(tags) {
    return Array.isArray(tags) ? tags.filter(tag => typeof tag === 'string').join(', ') : '';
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
 * @param {object} words {core, cast, places, loot, calamities, finale, endings, facts, ally, encounters, bestiary?, puzzles?}
 * @param {object} [options]
 * @param {string} [options.source] checks.source of the world ('bundled' or 'build')
 * @param {object} [options.madeBy] who made it ({kind: 'bundled'} or {kind: 'build'})
 * @param {boolean} [options.partial] check only the parts present and build no world
 * @returns {{ok: boolean, errors: string[], dropped: string[], world: object|null}}
 */
export function authoredWorld(input, words, { source = 'bundled', madeBy = { kind: 'bundled' }, partial = false } = {}) {
    const errors = [];
    const absent = part => partial && words?.[part] === undefined;
    const ownWorld = input?.genreId === OPEN_TABLE_ID;
    // Foe names and a bestiary are battle words; the player's own world needs them, having no stock.
    const battle = ownWorld || partial || words?.bestiary !== undefined
        || (Array.isArray(words?.encounters) && words.encounters.some(entry => entry?.foes !== undefined));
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
    // A build's truth may use the whole length checkWorld allows; bundled words keep the generated cap.
    const coreLimits = source === 'build' ? { digestMax: TEXT_CAPS.digest } : {};
    const core = absent('core') ? null : checked(worldCoreModule, words?.core, first, errors, coreLimits);
    const castWords = absent('cast') ? null : checked(worldCastModule, words?.cast, first, errors);
    const cast = applyCast(stockCast(ctx), castWords);
    const skeleton = skeletonOf(ctx, cast);
    skeleton.acts = applyCore(skeleton.acts, core);
    const values = Object.fromEntries(WORD_MODULES.map(module => [module.part, absent(module.part) ? null : checked(module, words?.[module.part], skeleton, errors)]));
    if (battle) {
        skeleton.digest = core?.digest ?? '';
        values.encounters = absent('encounters') ? null : checkedRows(worldEncountersModule, words?.encounters, skeleton.encounters.length, (entry, index) => foeLine(entry, index, errors), skeleton, errors);
        values.bestiary = absent('bestiary') ? null : checkedRows(worldBestiaryModule, words?.bestiary, skeleton.bestiary.length, entry => ({ look: entry?.look, weak: tagLine(entry?.weak), resist: tagLine(entry?.resist) }), skeleton, errors);
    }
    const parts = applyParts(skeleton, values);
    const encounters = battle ? parts.encounters : authoredEncounters(ctx, parts.locations, words?.encounters, errors);
    // The player's own world keeps only the fact written from its setting unless the build wrote them all.
    const ownFacts = ownWorld && words?.facts === undefined;
    const facts = ownFacts ? stockFacts(ctx, cast).slice(0, 1) : absent('facts') ? [] : authoredFacts(ctx, cast, words?.facts, errors);
    const allies = ownWorld ? [] : absent('ally') ? [] : authoredAllies(ctx, words?.ally, errors);
    if (partial) return { ok: errors.length === 0, errors, dropped: [], world: null };
    const world = assembleWorld({
        core: { public: skeleton.public, digest: core?.digest ?? '', flags: skeleton.flags.list },
        cast,
        locations: parts.locations,
        acts: parts.acts,
        calamities: parts.calamities,
        finale: parts.finale,
        facts,
        encounters: ownFacts ? encounters.map(encounter => {
            if (!encounter.rewards?.fact) return encounter;
            const rewards = { ...encounter.rewards };
            delete rewards.fact;
            return { ...encounter, rewards };
        }) : encounters,
        bestiary: battle ? parts.bestiary : stockBestiary(ctx, encounters),
        allies,
        endings: parts.endings,
        // The player's own world has no stock leads, only the ones it wrote.
        ...(ownWorld && words?.puzzles === undefined ? { puzzles: [] } : {}),
    }, { source, stockUsed: [], madeBy });
    world.checks.inputHash = named.hash;
    if (words?.puzzles !== undefined) {
        // The scenario's own lead words, laid over the same puzzle shapes. The
        // player's own world gets only the leads it wrote, never stock ones.
        const leads = buildPuzzles(world.sealed, ownWorld && Array.isArray(words.puzzles) ? { words: words.puzzles, count: words.puzzles.length } : { words: words.puzzles });
        errors.push(...leads.errors);
        world.sealed.puzzles = leads.puzzles;
    }
    const verdict = checkWorld(world);
    errors.push(...verdict.errors);
    if (errors.length) return { ok: false, errors, dropped: verdict.dropped, world: null };
    return { ok: true, errors: [], dropped: verdict.dropped, world: deepFreeze(verdict.world) };
}
