// The worldgen pipeline (plan 6.5). Stage 2 writes the world core, stage 3
// names the cast and then fans the other parts out together, stage 4 checks
// the whole world in code. Every part that fails twice is filled with the
// genre's stock part, and a world that fails its checks is replaced whole by
// the stock world, so a run always ends with a playable world. The player's
// own world (the Open Table rules kit) never runs on stock parts: any part the
// model did not write ends the run with no world and an honest failure.

import { canonicalJson, deepFreeze, sha256Hex } from '../rules/canonical.js';
import { OPEN_TABLE_ID } from '../rules/open-table.js';
import { runParallelSteps } from '../concurrency.js';
import { runBkModelStep } from '../run-step.js';
import { failureDetail } from '../llm-dispatch.js';
import {
    FAN_OUT_MODULES,
    isStockValue,
    worldCastModule,
    worldCoreModule,
    worldLoreText,
} from '../modules/worldgen.js';
import { checkWeaknesses, checkWorldFit } from '../decision-sites.js';
import { checkWorld } from './checks.js';
import { BUILD_PART_LIMITS, authoredAllies, authoredFacts, authoredPart, isSettingFact, settingFact } from './pinned.js';
import { buildPuzzles } from './puzzles.js';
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
        genreLabel: ctx.genre.id === OPEN_TABLE_ID ? '' : ctx.genre.label,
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
 * J16 lore_weakness: with a decision model, the bestiary's proposed weak and
 * resist tags are judged against the world's own words instead of keywords.
 * Unsupported tags are dropped; without an answer the keyword tags stand.
 */
async function groundBestiary(decision, skeleton, values, signal) {
    if (isStockValue(values.bestiary) || !Array.isArray(values.bestiary?.bestiary)) return values.bestiary;
    const words = values.bestiary.bestiary;
    const foes = skeleton.bestiary.map((entry, index) => ({
        name: entry.name,
        look: words[index]?.look ?? entry.look,
        weak: words[index]?.proposed?.weak ?? words[index]?.weak ?? [],
        resist: words[index]?.proposed?.resist ?? words[index]?.resist ?? [],
    }));
    const verdict = await checkWeaknesses(decision, { foes, loreText: worldLoreText(skeleton), signal });
    if (!verdict.ok) return values.bestiary;
    return { ...values.bestiary, bestiary: words.map((entry, index) => ({ ...entry, weak: verdict.keep[index].weak, resist: verdict.keep[index].resist })) };
}

const RERUN_PARTS = Object.freeze(['places', 'endings']);

/**
 * J16, then J7 world consistency (plan 6.5 stage 4): a location or ending that
 * does not fit the premise sends its part back for one more try; the new words
 * are kept only when the model manages them. Cast secrets are not asked
 * about: the other parts were written from the cast, so it is never re-run.
 */
async function decidedParts(jobContext, { skeleton, values, binding, generate, namespace, evidence, budget, sources, prose, allowNames, isPinned = () => false }) {
    const { decision } = jobContext;
    const premise = [skeleton.genreLabel, skeleton.public?.pitch, skeleton.public?.setting, skeleton.public?.objective, skeleton.ctx?.premise?.threat]
        .filter(Boolean).join(' ');
    const current = applyParts(skeleton, values);

    const checks = await runParallelSteps(jobContext, [
        {
            key: 'bestiary',
            stepNamespace: `${namespace}:j16`,
            // Pinned words stand as the build wrote them.
            run: stepCtx => (isPinned('bestiary') ? values.bestiary : groundBestiary(decision, skeleton, values, stepCtx.signal)),
        },
        {
            key: 'fit',
            stepNamespace: `${namespace}:j7:check`,
            run: stepCtx => checkWorldFit(decision, { premise, locations: current.locations, endings: current.endings, signal: stepCtx.signal }),
        },
    ], { scope: 'worldgen' });
    if (jobContext.signal?.aborted) {
        const err = new Error('aborted');
        err.name = 'AbortError';
        throw err;
    }
    if (checks.byKey.bestiary?.ok) values.bestiary = checks.byKey.bestiary.value;
    const verdict = checks.byKey.fit?.ok ? checks.byKey.fit.value : { ok: false };
    if (!verdict.ok) return applyParts(skeleton, values);

    const rerunTasks = RERUN_PARTS
        .filter(part => verdict.failed.has(part) && !isPinned(part))
        .map(part => {
            const module = FAN_OUT_MODULES.find(entry => entry.part === part);
            return {
                key: part,
                stepNamespace: `${namespace}:j7:${module.id}`,
                run: stepCtx => runBkModelStep(stepCtx, { module, ctx: { skeleton, evidence, budget, prose, allowNames, limits: stepCtx?.limits ?? null }, binding, generate, namespace: `${namespace}:j7` }),
            };
        });
    if (rerunTasks.length > 0) {
        const reruns = await runParallelSteps(jobContext, rerunTasks, { scope: 'worldgen' });
        if (jobContext.signal?.aborted) {
            const err = new Error('aborted');
            err.name = 'AbortError';
            throw err;
        }
        for (const item of reruns.results) {
            if (!item.ok) continue;
            const again = item.value;
            if (!isStockValue(again.value) && again.source !== 'fallback') {
                values[item.key] = again.value;
                sources[item.key] = again.source;
            }
        }
    }
    return applyParts(skeleton, values);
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
 * @param {object} [options.pinned] a campaign build's own words for the parts it has, in the shape
 *   authoredWorld reads. Those parts are laid over the skeleton as written and never sent to a model;
 *   only the rest is written. A pinned run never stands stock parts in for a part it could not write.
 * @returns {Promise<{world: object, stockUsed: string[], sources: object, errors: string[], dropped: string[], failure: {errors: string[], detail?: string}|null}>}
 */
export async function runWorldgen(jobContext, { input, binding = null, generate = null, progress = null, namespace = 'bk-world', evidence = null, budget, prose = null, allowNames = [], pinned = null } = {}) {
    let completed = 0;
    const sources = {};
    const pins = pinned && typeof pinned === 'object' ? pinned : null;
    const isPinned = part => pins?.[part] !== undefined;
    const pinErrors = [];
    // A pinned run counts only the parts it writes, then the checks.
    const total = pins ? WORLDGEN_PARTS.filter(part => !isPinned(part)).length + 1 : WORLDGEN_TOTAL;
    // The first part a configured model failed to write: { errors, detail }.
    let failure = null;
    const report = stage => progress?.({ stage, completed, total });
    const step = async (module, skeleton, activeContext = jobContext) => {
        if (isPinned(module.part)) {
            const checked = authoredPart(module, pins[module.part], skeleton, BUILD_PART_LIMITS[module.part] ?? {});
            pinErrors.push(...checked.errors);
            sources[module.part] = checked.value ? 'build' : 'stock';
            return checked.value;
        }
        const result = await runBkModelStep(activeContext, {
            module,
            ctx: { skeleton, evidence, budget, prose, allowNames, limits: activeContext?.limits ?? null },
            binding,
            generate,
            namespace,
        });
        const value = isStockValue(result.value) ? null : result.value;
        sources[module.part] = value ? result.source : 'stock';
        if (!failure && result.source === 'fallback' && !result.errors?.includes('no-model')) {
            failure = { errors: result.errors ?? [], ...(result.detail ? { detail: result.detail } : {}) };
        }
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
    const fannedBatch = await runParallelSteps(
        jobContext,
        FAN_OUT_MODULES.map(module => ({
            key: module.part,
            stepNamespace: `${namespace}:${module.id}`,
            run: stepCtx => step(module, skeleton, stepCtx),
        })),
        { scope: 'worldgen' },
    );
    if (jobContext.signal?.aborted) {
        const err = new Error('aborted');
        err.name = 'AbortError';
        throw err;
    }
    const values = {};
    for (const item of fannedBatch.results) {
        if (item.ok) {
            values[item.key] = item.value;
        } else {
            values[item.key] = null;
            failure ??= { errors: ['provider'], detail: failureDetail(item.error) };
            if (!sources[item.key]) {
                sources[item.key] = 'stock';
                completed += 1;
            }
        }
    }
    let parts = applyParts(skeleton, values);
    if (jobContext.decision) {
        parts = await decidedParts(jobContext, { skeleton, values, binding, generate, namespace, evidence, budget, sources, prose, allowNames, isPinned });
    }
    report('checks');

    const stockUsed = WORLDGEN_PARTS.filter(name => sources[name] === 'stock');
    const ownWorld = input.genreId === OPEN_TABLE_ID;
    // The player's own world and a campaign build never run on stock parts.
    const strict = ownWorld || pins !== null;
    if (pinErrors.length) {
        report('done');
        return { world: null, stockUsed, sources, errors: pinErrors, dropped: [], failure: { errors: ['checks'] } };
    }
    if (strict && stockUsed.length) {
        report('done');
        return { world: null, stockUsed, sources, errors: [], dropped: [], failure: failure ?? { errors: ['no-model'] } };
    }
    const pinnedErrors = [];
    // The player's own world keeps the one fact from its setting unless the build wrote all nine.
    const ownFacts = ownWorld && (!isPinned('facts') || isSettingFact(pins.facts));
    const facts = ownFacts
        ? settingFact(ctx, cast, isPinned('facts') ? pins.facts : null, pinnedErrors)
        : isPinned('facts') ? authoredFacts(ctx, cast, pins.facts, pinnedErrors) : stockFacts(ctx, cast);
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
        facts,
        encounters: ownFacts ? parts.encounters.map(encounter => {
            if (!encounter.rewards?.fact) return encounter;
            const rewards = { ...encounter.rewards };
            delete rewards.fact;
            return { ...encounter, rewards };
        }) : parts.encounters,
        bestiary: parts.bestiary,
        allies: ownWorld ? [] : isPinned('ally') ? authoredAllies(ctx, pins.ally, pinnedErrors) : stockAllies(ctx),
        endings: parts.endings,
        // The player's own world never runs on stock parts, so it has no stock leads.
        ...(ownWorld && !isPinned('puzzles') ? { puzzles: [] } : {}),
    }, {
        source: pins ? 'build' : 'worldgen',
        stockUsed,
        madeBy: { kind: pins ? 'build' : stockUsed.length === WORLDGEN_PARTS.length ? 'stock' : 'worldgen' },
    });
    draft.checks.inputHash = input.hash ?? sha256Hex(canonicalJson(input));
    if (isPinned('puzzles')) {
        // The build's own lead words, over the same puzzle shapes a complete build compiles to.
        const leads = buildPuzzles(draft.sealed, ownWorld && Array.isArray(pins.puzzles) ? { words: pins.puzzles, count: pins.puzzles.length } : { words: pins.puzzles });
        pinnedErrors.push(...leads.errors);
        draft.sealed.puzzles = leads.puzzles;
    }
    const verdict = checkWorld(draft);
    completed += 1;
    if ((!verdict.ok || pinnedErrors.length) && strict) {
        report('done');
        return { world: null, stockUsed: [], sources, errors: [...pinnedErrors, ...verdict.errors], dropped: [], failure: failure ?? { errors: ['checks'] } };
    }
    if (!verdict.ok) {
        const world = stockWorld(input);
        report('done');
        return { world, stockUsed: ['all'], sources, errors: verdict.errors, dropped: [], failure };
    }
    report('done');
    return { world: deepFreeze(verdict.world), stockUsed, sources, errors: [], dropped: verdict.dropped, failure };
}

export function usedStock(world) {
    return (world?.checks?.stockUsed ?? []).length > 0;
}
