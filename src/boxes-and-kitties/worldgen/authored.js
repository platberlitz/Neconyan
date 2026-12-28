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
import { withoutAuthoredNames } from '../content/authored-names.js';
import {
    WORD_MODULES,
    worldBestiaryModule,
    worldCastModule,
    worldCoreModule,
    worldEncountersModule,
} from '../modules/worldgen.js';
import { checkWorld } from './checks.js';
import { quietWorkroomSkeleton, WORKROOM_DISCOVERIES } from './doors-at-six.js';
import { applyCast, applyCore, applyParts, skeletonOf, worldgenInput } from './run.js';
import { BUILD_PART_LIMITS, authoredAllies, authoredFacts, checked, checkedRows, foeLine, isSettingFact, settingFact, tagLine } from './pinned.js';
import { buildPuzzles } from './puzzles.js';
import {
    assembleWorld,
    GOAL_FLAG,
    stockBestiary,
    stockCast,
    stockContext,
    stockDigest,
    stockEncounters,
} from './stock.js';

export { AUTHORED_FACTS } from './pinned.js';
export const AUTHORED_ENCOUNTERS = 3;

function authoredStart(words, parts, errors) {
    if (words?.core?.start === undefined) return null;
    const place = parts.locations.find(entry => entry.name === words.core.start);
    if (!place || !parts.acts[0].locations.includes(place.id)) {
        errors.push('core.start:not-in-act-1');
        return null;
    }
    return place.id;
}

function authoredEndings(words, endings, errors) {
    return endings.map((ending, index) => {
        const mark = words?.endings?.endings?.[index]?.onWin;
        if (mark === undefined) return ending;
        if (mark !== true || ending.class === 'defeat') {
            errors.push(`endings.${index}:on-win`);
            return ending;
        }
        return { ...ending, when: { flag: GOAL_FLAG } };
    });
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

/** Whether the battle words are the stock ones: every battle's foes and every kind of foe as stock lays them out. */
function stockBattleWords(ctx, locations, words) {
    const encounters = stockEncounters(ctx, locations);
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    return Array.isArray(words?.encounters) && Array.isArray(words?.bestiary)
        && same(words.encounters.map(entry => entry?.foes), encounters.map(entry => entry.enemies.map(enemy => enemy.name)))
        && same(words.bestiary.map(entry => [entry?.look, entry?.weak, entry?.resist]), stockBestiary(ctx, encounters).map(entry => [entry.look, entry.weak, entry.resist]));
}

/**
 * Lays authored words over the worldgen skeleton.
 * @param {object} input worldgenInput() fields: genreId, secondaryId, premise, title, pitch, seed, intensity, cover
 * @param {object} words {core, cast, places, loot, calamities, finale, endings, facts, ally, encounters, bestiary?, puzzles?}
 * @param {object} [options]
 * @param {string} [options.source] checks.source of the world ('bundled' or 'build')
 * @param {object} [options.madeBy] who made it ({kind: 'bundled'} or {kind: 'build'})
 * @param {boolean} [options.partial] check only the parts present and build no world
 * @param {string[]|null} [options.castSeeds] the names the cast slots are laid out with, in place of the
 *   people's own names: a kept world's people ids, so each person keeps the id the world gave them
 * @param {boolean} [options.keptWorld] the words of a world that was already played or drawn: its people may share a name
 * @param {boolean} [options.stockFoes] the kept world's battles kept their stock foes battle by battle: while the
 *   battle words are still those stock ones, the battles are laid out the same way again
 * @param {boolean} [options.kamige] the world of a kamige (worldgen/kamige.js): a part left out keeps its stock
 *   words, but no stock ally, fact, lead or battle joins a story somebody wrote
 * @param {boolean} [options.noFights] the bundled Doors at Six rules for a play without battles
 * @returns {{ok: boolean, errors: string[], dropped: string[], world: object|null}}
 */
export function authoredWorld(input, words, { source = 'bundled', madeBy = { kind: 'bundled' }, partial = false, castSeeds = null, keptWorld = false, stockFoes = false, kamige = false, noFights = false } = {}) {
    const errors = [];
    const absent = part => (partial || kamige) && words?.[part] === undefined;
    const ownWorld = input?.genreId === OPEN_TABLE_ID;
    // Foe names and a bestiary are battle words; the player's own world needs them, having no stock.
    const battleWords = ownWorld || partial || words?.bestiary !== undefined
        || (Array.isArray(words?.encounters) && words.encounters.some(entry => entry?.foes !== undefined));
    const people = Array.isArray(castSeeds) ? castSeeds : Array.isArray(words?.cast?.people) ? words.cast.people.map(person => person?.name) : [];
    const named = worldgenInput({
        ...input,
        seeds: {
            locations: Array.isArray(words?.core?.places) ? words.core.places : [],
            cast: [...people, words?.ally?.name].filter(name => typeof name === 'string'),
        },
    });
    const ctx = stockContext(named);
    const first = skeletonOf(ctx, stockCast(ctx));
    // A build's words may use the whole length the world allows; bundled words keep the generated caps.
    const limits = part => (source === 'build' ? BUILD_PART_LIMITS[part] ?? {} : {});
    const core = absent('core') ? null : checked(worldCoreModule, words?.core, first, errors, limits('core'));
    const storyId = /^bundled\|([a-z0-9-]+)$/.exec(input?.seed ?? '')?.[1];
    const castWords = absent('cast') ? null : checked(worldCastModule, words?.cast, first, errors, {
        allowDuplicates: keptWorld,
        nameForCheck: name => withoutAuthoredNames(name, storyId, { entity: true }),
    });
    const cast = applyCast(stockCast(ctx), castWords);
    const skeleton = skeletonOf(ctx, cast);
    skeleton.acts = applyCore(skeleton.acts, core);
    if (noFights) {
        if (!Array.isArray(words?.encounters) || words.encounters.length || words.bestiary !== undefined) errors.push('encounters:no-fights');
        quietWorkroomSkeleton(skeleton);
    }
    const battle = !noFights && battleWords && !(stockFoes && !partial && stockBattleWords(ctx, skeleton.locations, words));
    const values = Object.fromEntries(WORD_MODULES.map(module => [module.part, absent(module.part) ? null : checked(module, words?.[module.part], skeleton, errors, limits(module.part))]));
    if (battle) {
        skeleton.digest = core?.digest ?? '';
        values.encounters = absent('encounters') ? null : checkedRows(worldEncountersModule, words?.encounters, skeleton.encounters.length, (entry, index) => foeLine(entry, index, errors), skeleton, errors);
        // A written campaign can give stock enemy groups different names in
        // each encounter without changing their numbers, tactics or stats.
        if (words?.encounterLocalFoes === true && values.encounters) {
            skeleton.encounters = skeleton.encounters.map((encounter, index) => ({
                ...encounter,
                enemies: encounter.enemies.map((enemy, at) => ({ ...enemy, name: values.encounters.encounters[index].foes[at] })),
            }));
            skeleton.bestiary = stockBestiary(ctx, skeleton.encounters);
        }
        values.bestiary = absent('bestiary') ? null : checkedRows(worldBestiaryModule, words?.bestiary, skeleton.bestiary.length, entry => ({ look: entry?.look, weak: tagLine(entry?.weak), resist: tagLine(entry?.resist) }), skeleton, errors);
    }
    const parts = applyParts(skeleton, values);
    for (const [index, act] of parts.acts.entries()) {
        const arrival = words?.core?.acts?.[index]?.arrival;
        if (arrival !== undefined) act.arrival = arrival;
    }
    for (const [index, location] of parts.locations.entries()) {
        const worseExit = words?.places?.places?.[index]?.worseExit;
        if (worseExit !== undefined) location.worseExit = parts.locations.find(place => place.name === worseExit)?.id ?? null;
    }
    const start = authoredStart(words, parts, errors);
    const endings = authoredEndings(words, parts.endings, errors);
    const extraCast = words?.extraCast;
    if (extraCast !== undefined) {
        if (!Array.isArray(extraCast) || extraCast.length > 2 || extraCast.some(person => !person || typeof person !== 'object' || Array.isArray(person))) {
            errors.push('extraCast:people');
        } else {
            for (const { id, name, role, location, disposition = 'neutral', health = 20, starter, recruitable, houseFace, secret } of extraCast) {
                cast.push({ id, name, role, location: location ?? parts.locations[0]?.id, disposition, health,
                    ...(starter !== undefined ? { starter } : {}),
                    ...(recruitable !== undefined ? { recruitable } : {}),
                    ...(houseFace !== undefined ? { houseFace } : {}),
                    ...(secret !== undefined ? { secret } : {}),
                });
            }
        }
    }
    const encounters = noFights || (kamige && absent('encounters')) ? [] : battle ? parts.encounters : authoredEncounters(ctx, parts.locations, words?.encounters, errors);
    // The player's own world keeps only the fact written from its setting unless the build wrote them all.
    const ownFacts = ownWorld && (words?.facts === undefined || isSettingFact(words.facts));
    const facts = ownFacts ? settingFact(ctx, cast, words?.facts, errors) : absent('facts') ? [] : authoredFacts(ctx, cast, words?.facts, errors);
    const allies = ownWorld ? [] : absent('ally') ? [] : authoredAllies(ctx, words?.ally, errors);
    if (partial) return { ok: errors.length === 0, errors, dropped: [], world: null };
    const world = assembleWorld({
        core: { public: skeleton.public, digest: core?.digest ?? (kamige ? stockDigest(ctx) : ''), flags: skeleton.flags.list },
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
        endings,
        // The player's own world has no stock leads, only the ones it wrote.
        ...((ownWorld || kamige) && words?.puzzles === undefined ? { puzzles: [] } : {}),
    }, { source, stockUsed: [], madeBy });
    if (noFights) {
        world.sealed.noFights = true;
        for (const fact of facts) if (WORKROOM_DISCOVERIES.includes(fact.id)) fact.ownDiscovery = true;
    }
    if (start) world.sealed.start = start;
    world.checks.inputHash = named.hash;
    if (words?.puzzles !== undefined) {
        // The scenario's own lead words, laid over the same puzzle shapes. The
        // player's own world gets only the leads it wrote, never stock ones.
        const leads = buildPuzzles(world.sealed, {
            words: words.puzzles,
            ...((ownWorld || noFights) && Array.isArray(words.puzzles) ? { count: words.puzzles.length } : {}),
            ...(noFights ? { usedFacts: WORKROOM_DISCOVERIES } : {}),
        });
        errors.push(...leads.errors);
        world.sealed.puzzles = leads.puzzles;
    }
    const verdict = checkWorld(world);
    errors.push(...verdict.errors);
    if (errors.length) return { ok: false, errors, dropped: verdict.dropped, world: null };
    return { ok: true, errors: [], dropped: verdict.dropped, world: deepFreeze(verdict.world) };
}
