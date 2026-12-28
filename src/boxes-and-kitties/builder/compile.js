// Compiling a campaign build (plan 3.11): the build's parts become the words
// authoredWorld already takes, over the same skeleton worldgen and bundled
// scenarios use, so checkWorld has the final say on a built world too. A
// build with parts still to write compiles to a list of missing parts and the
// errors of the parts it has; every error is named by the part it belongs to.

import { canonicalJson, sha256Hex } from '../rules/canonical.js';
import { OPEN_TABLE_ID } from '../rules/open-table.js';
import { bundledEntry, bundledKamige, sanitiseScenario, SCENARIO_SCHEMA } from '../scenarios.js';
import { authoredWorld } from '../worldgen/authored.js';
import { hasDoorsLayout, quietWorkroomSkeleton } from '../worldgen/doors-at-six.js';
import { actionsWithoutSkill, authoredKamige } from '../worldgen/kamige.js';
import { applyCast, skeletonOf, worldgenInput } from '../worldgen/run.js';
import { stockCast, stockContext } from '../worldgen/stock.js';
import { kamigeWords, kamigeWritten } from './kamige-compile.js';
import { kamigeReason } from './kamige-reasons.js';
import { isEmptyPartValue, requiredParts } from './model.js';

/** Error codes from the scenario check, the worldgen validators and checkWorld, by the part they name. */
const ERROR_PARTS = Object.freeze([
    [/^(premise|public)[.:]/, 'premise'],
    [/^location\.[^.:]+:(text|prompt_like|id)$/, 'core'],
    [/^(core[.:]|digest$|acts:|act\.\d+(\.(title|goal|beat|arrival)|:(n|locations|unreachable|push_on|arrival))|locations:|flags:)/, 'core'],
    [/^(cast[.:]|flag\.)/, 'cast'],
    [/^(places[.:]|location\.|affordances:)/, 'places'],
    [/^(loot[.:]|act\.\d+(:loot|\.loot))/, 'loot'],
    [/^calamit/, 'calamities'],
    [/^finale/, 'finale'],
    [/^endings?[.:]/, 'endings'],
    [/^facts?[.:]/, 'facts'],
    [/^ally[.:]/, 'ally'],
    [/^encounters?[.:]/, 'encounters'],
    [/^bestiary[.:]/, 'bestiary'],
    [/^puzzles?[.:]/, 'puzzles'],
]);

/** The part an error code belongs to; 'world' when no single part can be named. */
export function partForError(code) {
    const value = String(code ?? '');
    for (const [pattern, part] of ERROR_PARTS) if (pattern.test(value)) return part;
    return 'world';
}

function filled(build, part) {
    const record = build.parts?.[part];
    return !!record && record.status !== 'empty' && !isEmptyPartValue(part, record.value);
}

function isOwnWorld(build) {
    return build.parts?.premise?.value?.genre === OPEN_TABLE_ID;
}

/** Required parts that hold nothing yet. */
export function missingParts(build) {
    return requiredParts(build).filter(part => !filled(build, part));
}

/** The build's premise as a bk.scenario/1 record, checked like the scenario editor's. */
export function compileScenario(build) {
    const premise = build.parts.premise.value;
    const checked = sanitiseScenario({
        schema: SCENARIO_SCHEMA,
        id: build.id,
        title: premise.title || build.title,
        genre: premise.genre ?? undefined,
        secondaryGenre: premise.secondaryGenre ?? undefined,
        pitch: premise.pitch,
        length: premise.length ?? undefined,
        recommendedTier: premise.recommendedTier ?? undefined,
        ...(premise.intensity ? { content: { intensity: premise.intensity } } : {}),
        premise: { setting: premise.setting, playerRole: premise.playerRole, objective: premise.objective, threat: premise.threat },
        notes: premise.notes,
    }, { source: 'user', kamige: build.kind === 'kamige' });
    const errors = [...checked.errors, ...checked.advisories.filter(code => code.endsWith(':prompt_like'))].map(code => `premise.${code}`);
    if (premise.genre === OPEN_TABLE_ID && premise.secondaryGenre) errors.push('premise.secondaryGenre:own_world');
    if (errors.length || !checked.scenario) return { scenario: null, errors };
    const basedOn = build.origin?.scenarioId ?? null;
    return { scenario: { ...checked.scenario, source: 'build', basedOn, ...(premise.description ? { description: premise.description } : {}) }, errors: [] };
}

/**
 * The worldgen input a build's world is laid over. The build's seed fixes the
 * layout; a kept world (origin.layout) keeps the seed and cover it was laid
 * out with, unchanged, so its words land on the same skeleton.
 */
export function compileInput(build, scenario) {
    const layout = build.origin?.layout;
    return worldgenInput({
        genreId: scenario.genre,
        secondaryId: scenario.secondaryGenre ?? null,
        premise: scenario.premise,
        title: scenario.title,
        pitch: scenario.pitch,
        seed: layout ? layout.seed : `build|${build.seed}`,
        intensity: scenario.content.intensity,
        cover: layout ? layout.cover : scenario.cover,
    });
}

/**
 * The names the six cast slots are laid out with: a kept world's own people
 * ids, so each keeps its id, place and links; otherwise null and the build's
 * own people name them.
 */
export function layoutCast(build) {
    const cast = build.origin?.layout?.cast;
    return Array.isArray(cast) && cast.length ? cast : null;
}

const WORD_OF = Object.freeze({
    core: value => ({ digest: value.digest, places: value.places, acts: value.acts }),
    cast: value => ({ people: value.map(person => ({ name: person.name, role: person.role, secret: person.secret })) }),
    places: value => ({ places: value.map(place => ({ actions: place.actions.map(action => (action && typeof action === 'object' ? Object.fromEntries(Object.entries(action).filter(([name]) => name !== 'key')) : action)) })) }),
    loot: value => ({ items: value }),
    calamities: value => ({ cards: value.map(card => ({ title: card.title, mustDepict: card.mustDepict })) }),
    finale: value => ({ actions: value }),
    endings: value => ({ endings: value.map(ending => ({ title: ending.title, epilogue: ending.epilogue })) }),
    facts: value => value,
    ally: value => ({ name: value.name, about: value.about }),
    encounters: value => value.map(encounter => ({ title: encounter.title, prompt: encounter.prompt, foes: encounter.foes })),
    bestiary: value => value.map(entry => ({ look: entry.look, weak: entry.weak, resist: entry.resist })),
    puzzles: value => value.map(leadWords),
});

/**
 * A lead's words without the fields left blank. A blank field keeps the
 * stock words of its puzzle shape, as a field the lead never named does.
 */
function leadWords(lead) {
    const blank = item => (typeof item === 'string' ? (item.trim() ? item : null) : Array.isArray(item) ? item.map(blank) : item);
    const words = {};
    for (const [key, item] of Object.entries(lead)) {
        const kept = blank(item);
        if (kept === null || (Array.isArray(kept) && kept.flat().every(entry => entry === null))) continue;
        words[key] = kept;
    }
    return words;
}

/** The registered story supplying fixed rules and cast to a kept layout. */
export function bundledOrigin(build) {
    const id = /^bundled\|([a-z0-9-]+)$/.exec(build.origin?.layout?.seed ?? '')?.[1];
    return id ? (build.kind === 'kamige' ? bundledKamige().entries[id] : bundledEntry(id)) : null;
}

/** The words of every written world part, in the shape authoredWorld reads. */
export function compileWords(build) {
    const words = {};
    for (const [part, toWords] of Object.entries(WORD_OF)) {
        if (part === 'ally' && isOwnWorld(build)) continue;
        if (filled(build, part)) words[part] = toWords(build.parts[part].value);
    }
    if (hasDoorsLayout(build)) words.encounters ??= [];
    const entry = bundledOrigin(build);
    if (entry) {
        if (entry.extraCast?.length) words.extraCast = entry.extraCast;
        if (entry.encounterLocalFoes) words.encounterLocalFoes = true;
        const sealed = entry.world.sealed;
        if (sealed?.start && words.core) {
            const index = sealed.locations.findIndex(place => place.id === sealed.start);
            words.core.start = words.core.places[index];
        }
        if (words.core && sealed.acts.some(act => act.arrival)) {
            words.core.acts = words.core.acts.map((act, index) => {
                const arrival = sealed.acts[index]?.arrival;
                return arrival ? { ...act, arrival } : act;
            });
        }
        if (words.core && words.places && entry.worseExits) {
            for (const [index, location] of words.places.places.entries()) {
                if (!entry.worseExits[index]) continue;
                const exit = sealed.locations.findIndex(place => place.id === sealed.locations[index].worseExit);
                location.worseExit = words.core.places[exit];
            }
        }
        if (words.endings && sealed?.endings) {
            for (const [index, ending] of words.endings.endings.entries()) {
                if (sealed.endings[index]?.when?.flag === 'goal_won') ending.onWin = true;
            }
        }
    }
    return words;
}

/**
 * Compiles a build. Pure and deterministic: the same build always gives the
 * same world. No model is called; missing parts are listed, not written.
 * @returns {{ok: boolean, scenario: object|null, input: object|null, words: object|null, missing: string[],
 *   errors: {part: string, code: string}[], invalid: string[], world: object|null, dropped: string[],
 *   inputHash: string|null, wordsHash: string|null}}
 */
export function compileBuild(build, { gm = null, invited = [] } = {}) {
    const missing = missingParts(build);
    const base = { ok: false, scenario: null, input: null, words: null, missing, errors: [], invalid: [], world: null, dropped: [], inputHash: null, wordsHash: null };
    if (missing.includes('premise')) return base;
    const { scenario, errors: premiseErrors } = compileScenario(build);
    if (!scenario) {
        const errors = premiseErrors.map(code => ({ part: 'premise', code }));
        return { ...base, errors, invalid: ['premise'] };
    }
    if (build.kind === 'kamige') return compileKamige(build, scenario, base, { gm, invited });
    const input = compileInput(build, scenario);
    const words = compileWords(build);
    const built = authoredWorld(input, words, {
        source: 'build',
        madeBy: { kind: 'build' },
        partial: missing.length > 0,
        castSeeds: layoutCast(build),
        keptWorld: Boolean(build.origin?.layout),
        stockFoes: build.origin?.layout?.foes === 'stock',
        noFights: hasDoorsLayout(build),
    });
    const errors = [...new Set(built.errors)].map(code => ({ part: partForError(code), code }));
    return {
        ...base,
        ok: missing.length === 0 && built.ok,
        scenario,
        input,
        words,
        errors,
        invalid: [...new Set(errors.map(error => error.part))],
        world: built.world,
        dropped: built.dropped,
        inputHash: input.hash,
        wordsHash: sha256Hex(canonicalJson(words)),
    };
}

/**
 * A kamige compiles through the same door as the bundled ones. Nothing is written for it
 * here, so it needs every part first; what is wrong with the parts it has is told then.
 */
function compileKamige(build, scenario, base, options = {}) {
    const failed = (codes, more = {}) => {
        const errors = [...new Set(codes)].map(code => ({ part: kamigeReason(code).part ?? partForError(code), code }));
        return { ...base, scenario, errors, invalid: [...new Set(errors.map(error => error.part))], ...more };
    };
    if (base.missing.length) return failed([]);
    const input = compileInput(build, scenario);
    const words = kamigeWords(compileWords(build));
    const { written, errors } = kamigeWritten(build, { gm: options.gm ?? null, invited: options.invited ?? [] });
    const origin = bundledOrigin(build);
    const guest = origin?.world.sealed.kamige?.scripts?.guest;
    if (guest && written.scripts) {
        const endingIds = new Set([
            ...written.endings.map(ending => ending.id),
            ...Object.keys(written.earlyEndings ?? {}).map(id => `early-${id}`),
        ]);
        written.scripts.guest = {
            scenes: Object.fromEntries(Object.entries(guest.scenes).filter(([id]) => Object.hasOwn(written.scripts.scenes, id))),
            endings: Object.fromEntries(Object.entries(guest.endings).filter(([id]) => endingIds.has(id))),
        };
    }
    const more = { input, words, inputHash: input.hash, wordsHash: sha256Hex(canonicalJson({ words, written })) };
    const refused = [...errors, ...actionsWithoutSkill(words)];
    if (refused.length) return failed(refused, more);
    let built;
    try {
        built = authoredKamige(input, words, written, { lengthId: scenario.length, source: 'build', workroom: Boolean(origin?.workroomVoices) });
    } catch (error) {
        // Imported rules can be wrong in ways the checks never met. That is a refusal, not a crash.
        return failed(['kamige:unreadable'], { ...more, dropped: [String(error?.message ?? error).slice(0, 160)] });
    }
    return built.ok ? { ...base, ...more, ok: true, scenario, world: built.world } : failed(built.errors, more);
}

/**
 * What is wrong with the parts a kamige has already, that writing its `unfinished` parts would not put right.
 * The chapters are only judged once nothing they are built on is still to be written.
 * @returns {{part: string, code: string}[]}
 */
export function lastingFaults(build, unfinished, { gm = null, invited = [] } = {}) {
    const faults = codes => [...new Set(codes)]
        .map(code => ({ part: kamigeReason(code).part ?? partForError(code), code }))
        .filter(error => !unfinished.includes(error.part));
    const words = kamigeWords(compileWords(build));
    const unnamed = actionsWithoutSkill(words);
    if (unfinished.includes('premise')) return faults(unnamed);
    const { scenario, errors } = compileScenario(build);
    if (!scenario) return errors.map(code => ({ part: 'premise', code }));
    if (unnamed.length) return faults(unnamed);
    const whole = unfinished.every(part => part === 'finale' || part === 'loot');
    const chart = whole ? kamigeWritten(build, { gm, invited }) : { written: null, errors: [] };
    if (chart.errors.length) return faults(chart.errors);
    try {
        const workroom = Boolean(bundledOrigin(build)?.workroomVoices);
        return faults(authoredKamige(compileInput(build, scenario), words, chart.written, { lengthId: scenario.length, source: 'build', workroom }).errors ?? []);
    } catch {
        return [];
    }
}

/** The build.compiled record kept beside a compile (plan 3.4). */
export function compiledRecord(result, at) {
    return {
        inputHash: result.inputHash,
        wordsHash: result.wordsHash,
        ok: result.ok,
        errors: result.errors.map(error => `${error.part}:${error.code}`),
        at,
    };
}

/**
 * The slots a build's words must fill, from the same skeleton compiling uses:
 * how many places, actions, items, cards, endings, battles and kinds of foe,
 * and what each one is for. Null until the premise compiles.
 */
export function buildSkeleton(build) {
    if (!filled(build, 'premise')) return null;
    const { scenario } = compileScenario(build);
    if (!scenario) return null;
    const words = compileWords(build);
    const people = Array.isArray(words.cast?.people) ? words.cast.people.map(person => person.name) : [];
    const ctx = stockContext(worldgenInput({
        ...compileInput(build, scenario),
        seeds: { locations: words.core?.places ?? [], cast: [...(layoutCast(build) ?? people), words.ally?.name].filter(name => typeof name === 'string') },
    }));
    const skeleton = skeletonOf(ctx, applyCast(stockCast(ctx), null));
    if (hasDoorsLayout(build)) quietWorkroomSkeleton(skeleton);
    return {
        places: skeleton.locations.map(place => ({ name: place.name, actions: place.affordances.map(entry => ({ skill: entry.skill, text: entry.text })) })),
        cast: skeleton.cast.map(person => ({ slot: person.slot, role: person.role, disposition: person.disposition })),
        acts: skeleton.acts.length,
        loot: skeleton.loot.map(item => (item.consumable ? { consumable: item.consumable } : { tool: item.bonus.skill })),
        calamities: skeleton.calamities.map(card => ({ stake: card.stake, minor: card.minor })),
        finale: skeleton.finale.map(entry => entry.skills),
        endings: skeleton.endings.map(ending => ending.class),
        facts: 9,
        encounters: skeleton.encounters.map(encounter => ({ frame: encounter.frame, act: encounter.act, foes: encounter.enemies.map(enemy => enemy.template) })),
        bestiary: skeleton.bestiary.map(entry => entry.template),
        ally: !isOwnWorld(build),
    };
}

/** Part values from a bundled scenario's words (bk.bundled-scenario/1), for 'Build out'. */
export function partsFromWords(words) {
    const parts = {};
    const set = (part, value) => {
        if (value !== undefined) parts[part] = { value, status: 'drafted', by: { kind: 'scenario', label: '' } };
    };
    set('core', words?.core ? { digest: words.core.digest, places: words.core.places, acts: words.core.acts } : undefined);
    set('cast', words?.cast?.people?.map(person => ({ name: person.name, role: person.role, secret: person.secret, disposition: null })));
    set('places', words?.places?.places?.map(place => ({ about: '', actions: place.actions })));
    set('loot', words?.loot?.items);
    set('calamities', words?.calamities?.cards);
    set('finale', words?.finale?.actions);
    set('endings', words?.endings?.endings);
    set('facts', words?.facts);
    set('ally', words?.ally ? { name: words.ally.name, about: words.ally.about } : undefined);
    set('encounters', words?.encounters?.map(encounter => ({ title: encounter.title, prompt: encounter.prompt, foes: encounter.foes ?? [] })));
    set('bestiary', words?.bestiary);
    set('puzzles', words?.puzzles);
    return parts;
}
