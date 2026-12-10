// The worldgen pipeline (plan 6.5). Stage 2 writes the world core, stage 3
// names the cast and then fans the other parts out together, stage 4 checks
// the whole world in code. Every part that fails twice is filled with the
// genre's stock part, and a world that fails its checks is replaced whole by
// the stock world, so a run always ends with a playable world.

import { canonicalJson, deepFreeze, sha256Hex } from '../rules/canonical.js';
import { runBkModelStep } from '../run-step.js';
import {
    FAN_OUT_MODULES,
    isStockValue,
    worldCastModule,
    worldCoreModule,
} from '../modules/worldgen.js';
import { checkWorld } from './checks.js';
import {
    assembleWorld,
    stockActs,
    stockAllies,
    stockBestiary,
    stockCalamities,
    stockCast,
    stockContext,
    stockDigest,
    stockEncounters,
    stockEndings,
    stockFacts,
    stockFinale,
    stockFlags,
    stockLocations,
    stockLoot,
    stockPublic,
    stockWorld,
} from './stock.js';

export const WORLDGEN_PARTS = Object.freeze(['core', 'cast', ...FAN_OUT_MODULES.map(module => module.part)]);
export const WORLDGEN_TOTAL = WORLDGEN_PARTS.length + 1;

function cap(text, max) {
    return String(text ?? '').slice(0, max);
}

/** The frozen worldgen input, hashed so a rerun with the same input is recognisable. */
export function worldgenInput({ genreId, secondaryId = null, premise = {}, title = '', pitch = '', seed, intensity = null, cover = null, seeds = null }) {
    const input = {
        genreId,
        secondaryId: secondaryId ?? null,
        premise: {
            setting: cap(premise?.setting, 300),
            playerRole: cap(premise?.playerRole, 200),
            objective: cap(premise?.objective, 200),
            threat: cap(premise?.threat, 200),
        },
        title: cap(title, 80),
        pitch: cap(pitch, 300),
        seed: String(seed ?? ''),
        intensity,
        cover,
        seeds: seeds ? { locations: [...(seeds.locations ?? [])].slice(0, 6), cast: [...(seeds.cast ?? [])].slice(0, 8) } : null,
    };
    return { ...input, hash: sha256Hex(canonicalJson(input)) };
}

export function withPlaceNames(ctx, names) {
    return { ...ctx, places: ctx.places.map((place, index) => ({ ...place, name: names[index] ?? place.name })) };
}

export function skeletonOf(ctx, cast) {
    const flags = stockFlags(cast);
    const locations = stockLocations(ctx, cast, flags);
    const loot = stockLoot(ctx);
    const encounters = stockEncounters(ctx, locations);
    return {
        ctx,
        flags,
        public: stockPublic(ctx),
        genreLabel: ctx.genre.label,
        tone: ctx.genre.narrationGuide,
        cast,
        locations,
        lootTables: loot,
        loot: loot.flat(),
        acts: stockActs(ctx, locations, loot),
        calamities: stockCalamities(ctx),
        finale: stockFinale(ctx, cast),
        endings: stockEndings(ctx, flags),
        encounters,
        bestiary: stockBestiary(ctx, encounters),
    };
}

/**
 * The encounter words rename each kind of foe (first name given wins, so a
 * kind keeps one name across battles); the bestiary words add the look and
 * the weak and resist tags, carried onto every group of that kind.
 */
export function applyBattleParts(skeleton, values) {
    const renamed = new Map();
    const encounterWords = isStockValue(values.encounters) ? null : values.encounters?.encounters;
    if (encounterWords) {
        skeleton.encounters.forEach((encounter, index) => encounter.enemies.forEach((enemy, at) => {
            const key = enemy.name.toLowerCase();
            const name = encounterWords[index]?.foes?.[at];
            if (name && !renamed.has(key)) renamed.set(key, name);
        }));
    }
    const beastWords = isStockValue(values.bestiary) ? null : values.bestiary?.bestiary;
    const traits = new Map();
    const bestiary = skeleton.bestiary.map((entry, index) => {
        const words = beastWords?.[index];
        const next = {
            ...entry,
            name: renamed.get(entry.name.toLowerCase()) ?? entry.name,
            ...(words ? { look: words.look, weak: [...words.weak], resist: [...words.resist] } : {}),
        };
        traits.set(entry.name.toLowerCase(), next);
        return next;
    });
    const encounters = skeleton.encounters.map((encounter, index) => ({
        ...encounter,
        ...(encounterWords ? { title: encounterWords[index].title, prompt: encounterWords[index].prompt } : {}),
        enemies: encounter.enemies.map(enemy => {
            const kind = traits.get(enemy.name.toLowerCase());
            return kind ? { ...enemy, name: kind.name, weak: [...kind.weak], resist: [...kind.resist] } : { ...enemy };
        }),
    }));
    return { encounters, bestiary };
}

export function applyCast(cast, value) {
    if (isStockValue(value)) return cast;
    return cast.map((person, index) => ({ ...person, ...value.people[index] }));
}

export function applyCore(acts, value) {
    if (isStockValue(value)) return acts;
    return acts.map((act, index) => ({ ...act, ...value.acts[index] }));
}

export function applyParts(skeleton, values) {
    const locations = isStockValue(values.places) ? skeleton.locations : skeleton.locations.map((place, index) => ({
        ...place,
        affordances: place.affordances.map((entry, at) => ({ ...entry, text: values.places.places[index][at] })),
    }));
    let itemIndex = 0;
    const lootTables = isStockValue(values.loot) ? skeleton.lootTables : skeleton.lootTables.map(table => table.map(item => {
        const name = values.loot.items[itemIndex];
        itemIndex += 1;
        return { ...item, name };
    }));
    const calamities = isStockValue(values.calamities) ? skeleton.calamities : skeleton.calamities.map((card, index) => ({ ...card, ...values.calamities.cards[index] }));
    const finale = isStockValue(values.finale) ? skeleton.finale : skeleton.finale.map((entry, index) => ({ ...entry, text: values.finale.actions[index] }));
    const endings = isStockValue(values.endings) ? skeleton.endings : skeleton.endings.map((ending, index) => ({
        ...ending,
        title: values.endings.endings[index].title,
        epilogueFacts: [values.endings.endings[index].epilogue],
    }));
    const acts = skeleton.acts.map((act, index) => ({ ...act, locations: act.locations, lootTable: lootTables[index] }));
    return { locations, lootTables, calamities, finale, endings, acts, ...applyBattleParts(skeleton, values) };
}

/**
 * Builds a world for a draft or a campaign.
 * @param {object} jobContext from createStepContext
 * @param {object} options
 * @param {object} options.input worldgenInput()
 * @param {object} [options.binding] model binding; without one every part is stock
 * @param {Function} [options.generate]
 * @param {(progress: {stage: string, completed: number, total: number}) => void} [options.progress]
 * @param {string} [options.namespace] artifact namespace for cached steps
 * @param {object} [options.evidence] {lore, web} background notes
 * @returns {Promise<{world: object, stockUsed: string[], sources: object, errors: string[], dropped: string[]}>}
 */
export async function runWorldgen(jobContext, { input, binding = null, generate = null, progress = null, namespace = 'bk-world', evidence = null, budget } = {}) {
    let completed = 0;
    const sources = {};
    const report = stage => progress?.({ stage, completed, total: WORLDGEN_TOTAL });
    const step = async (module, skeleton) => {
        const result = await runBkModelStep(jobContext, {
            module,
            ctx: { skeleton, evidence, budget },
            binding,
            generate,
            namespace,
        });
        const value = isStockValue(result.value) ? null : result.value;
        sources[module.part] = value ? result.source : 'stock';
        completed += 1;
        return value;
    };

    report('core');
    let ctx = stockContext(input);
    const core = await step(worldCoreModule, skeletonOf(ctx, stockCast(ctx)));
    if (core) ctx = withPlaceNames(ctx, core.places);
    report('parts');
    let cast = stockCast(ctx);
    cast = applyCast(cast, await step(worldCastModule, skeletonOf(ctx, cast)));
    const skeleton = skeletonOf(ctx, cast);
    skeleton.acts = applyCore(skeleton.acts, core);
    skeleton.digest = core?.digest ?? '';
    const fanned = await Promise.all(FAN_OUT_MODULES.map(module => step(module, skeleton).then(value => [module.part, value])));
    const parts = applyParts(skeleton, Object.fromEntries(fanned));
    report('checks');

    const stockUsed = WORLDGEN_PARTS.filter(name => sources[name] === 'stock');
    const draft = assembleWorld({
        core: {
            public: skeleton.public,
            digest: core?.digest ?? stockDigest(ctx),
            flags: skeleton.flags.list,
        },
        cast,
        locations: parts.locations,
        acts: parts.acts,
        calamities: parts.calamities,
        finale: parts.finale,
        facts: stockFacts(ctx, cast),
        encounters: parts.encounters,
        bestiary: parts.bestiary,
        allies: stockAllies(ctx),
        endings: parts.endings,
    }, {
        source: 'worldgen',
        stockUsed,
        madeBy: { kind: stockUsed.length === WORLDGEN_PARTS.length ? 'stock' : 'worldgen' },
    });
    draft.checks.inputHash = input.hash ?? sha256Hex(canonicalJson(input));
    const verdict = checkWorld(draft);
    completed += 1;
    if (!verdict.ok) {
        const world = stockWorld(input);
        report('done');
        return { world, stockUsed: ['all'], sources, errors: verdict.errors, dropped: [] };
    }
    report('done');
    return { world: deepFreeze(verdict.world), stockUsed, sources, errors: [], dropped: verdict.dropped };
}

export function usedStock(world) {
    return (world?.checks?.stockUsed ?? []).length > 0;
}
