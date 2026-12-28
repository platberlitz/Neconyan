// Scenarios: the bundled campaigns and the player's own. A scenario is the
// premise a world is built from. Bundled ones ship the words of a prebuilt
// world; the player's own copies, edits and imports go through the same
// strict check, which keeps known fields only and caps every text.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { LANTERN_BELOW_SCENARIO, LANTERN_BELOW_WORLD } from './content/the-lantern-below.js';
import { complicationPool, genreFor, hasCampaignGenre, hasGenre } from './genres.js';
import { promptLikeScore, sanitiseText } from './prompts/sanitise.js';
import { canonicalJson, clone, deepFreeze, sha256Hex } from './rules/canonical.js';
import { WORKROOM_PEOPLE } from './rules/story-gender.js';
import { DISPOSITIONS, LENGTHS, TIERS } from './rules/tables/v1.js';
import { BUNDLED_ID_PATTERN, ID_PATTERN } from './store/paths.js';
import { validateStageProp } from './stage-prop-html.js';
import { authoredWorld } from './worldgen/authored.js';
import { actionsWithoutSkill, authoredKamige } from './worldgen/kamige.js';
import { worldgenInput } from './worldgen/run.js';

export const SCENARIO_SCHEMA = 'bk.scenario/1';
export const BUNDLED_FILE_SCHEMA = 'bk.bundled-scenario/1';
export const SCENARIOS_DIR = fileURLToPath(new URL('../../default/content/boxes-and-kitties/scenarios/', import.meta.url));
export const KAMIGE_FILE_SCHEMA = 'bk.bundled-kamige/1';
export const KAMIGE_DIR = fileURLToPath(new URL('../../default/content/boxes-and-kitties/kamige/', import.meta.url));
/** The bundled kamige. They have a list of their own, so no campaign list shows them. */
export const BUNDLED_KAMIGE_IDS = Object.freeze(['kneading-you', 'twelve-for-supper', 'noon-at-midnight', 'the-parcel-for-nobody']);
export const IMPORT_MAX_BYTES = 512 * 1024;
export const MAX_USER_SCENARIOS = 100;
export const SEED_LOCATIONS_MAX = 6;
export const SEED_CAST_MAX = 8;
export const SCENARIO_PROPS_MAX = 6;
export const COVER_PATTERN = /^bk-art\/[a-z0-9-]{1,60}$/;

export const BUNDLED_SCENARIO_IDS = Object.freeze([
    'the-lantern-below',
    'crown-of-thistles',
    'the-ninth-bell',
    'neon-wake',
    'last-train-to-perdition',
    'the-glass-vault',
    'salt-and-thunder',
    'ashfall-road',
    'murder-at-wren-cottage',
    'the-quiet-between-stars',
    'blackwater-manor',
    'the-jade-stair',
    'the-pale-blue-envelope',
    'doors-at-six',
]);

export const SCENARIO_TEXT_CAPS = Object.freeze({
    title: 80,
    pitch: 300,
    setting: 300,
    playerRole: 200,
    objective: 200,
    threat: 200,
    notes: 2000,
    seedLocation: 48,
    castName: 48,
    castRole: 60,
});

const PREMISE_FIELDS = ['setting', 'playerRole', 'objective', 'threat'];
const KNOWN_FIELDS = new Set([
    'schema', 'id', 'source', 'title', 'cover', 'genre', 'secondaryGenre', 'pitch', 'length',
    'recommendedTier', 'content', 'premise', 'notes', 'locks', 'seeds', 'props', 'prebuiltWorld',
    'spoilerSealed', 'basedOn', 'revision', 'createdAt', 'updatedAt',
]);

function isPlainObject(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function cleanText(value, max, field, problems) {
    if (value === undefined || value === null) return '';
    if (typeof value !== 'string') {
        problems.errors.push(`${field}:type`);
        return '';
    }
    const text = sanitiseText(value, { max }).replace(/\u2014/g, ', ').trim();
    if (text && promptLikeScore(text) >= 0.5) problems.advisories.push(`${field}:prompt_like`);
    return text;
}

function cleanSeeds(seeds, problems) {
    if (seeds === undefined || seeds === null) return null;
    if (!isPlainObject(seeds)) {
        problems.errors.push('seeds:type');
        return null;
    }
    for (const key of Object.keys(seeds)) {
        if (key !== 'locations' && key !== 'cast') problems.advisories.push(`seeds.${key}:dropped`);
    }
    const locations = (Array.isArray(seeds.locations) ? seeds.locations : [])
        .slice(0, SEED_LOCATIONS_MAX)
        .map((name, index) => cleanText(name, SCENARIO_TEXT_CAPS.seedLocation, `seeds.locations.${index}`, problems))
        .filter(Boolean);
    const cast = (Array.isArray(seeds.cast) ? seeds.cast : [])
        .slice(0, SEED_CAST_MAX)
        .map((entry, index) => {
            const person = typeof entry === 'string' ? { name: entry } : (isPlainObject(entry) ? entry : {});
            const name = cleanText(person.name, SCENARIO_TEXT_CAPS.castName, `seeds.cast.${index}.name`, problems);
            if (!name) return null;
            const role = cleanText(person.role, SCENARIO_TEXT_CAPS.castRole, `seeds.cast.${index}.role`, problems);
            const disposition = DISPOSITIONS.includes(person.disposition) ? person.disposition : 'neutral';
            return { name, role, disposition };
        })
        .filter(Boolean);
    if ((Array.isArray(seeds.locations) && seeds.locations.length > SEED_LOCATIONS_MAX)
        || (Array.isArray(seeds.cast) && seeds.cast.length > SEED_CAST_MAX)) {
        problems.advisories.push('seeds:trimmed');
    }
    if (!locations.length && !cast.length) return null;
    return { locations, cast };
}

function cleanScenarioProps(rawProps, problems) {
    if (rawProps === undefined || rawProps === null) return null;
    if (!Array.isArray(rawProps)) {
        problems.errors.push('props:type');
        return null;
    }
    if (rawProps.length > SCENARIO_PROPS_MAX) {
        problems.advisories.push('props:trimmed');
    }
    const kept = [];
    for (let i = 0; i < Math.min(rawProps.length, SCENARIO_PROPS_MAX); i += 1) {
        const valid = validateStageProp(rawProps[i], { idPrefix: `scprop-${i + 1}` });
        if (!valid) {
            problems.advisories.push(`props.${i}:dropped`);
            continue;
        }
        kept.push(valid);
    }
    return kept.length ? kept : null;
}

/**
 * Strict check for a scenario from a bundled file, the editor or an import.
 * Unknown fields are dropped (listed in advisories); text is sanitised and capped.
 * @param {unknown} raw
 * @param {{source?: 'bundled'|'user', keepId?: boolean}} [options]
 * @returns {{ok: boolean, scenario: object|null, errors: string[], advisories: string[]}}
 */
export function sanitiseScenario(raw, { source = 'user', keepId = true, kamige = false } = {}) {
    const problems = { errors: [], advisories: [] };
    if (!isPlainObject(raw)) return { ok: false, scenario: null, errors: ['scenario:type'], advisories: [] };
    if (raw.schema !== SCENARIO_SCHEMA) problems.errors.push('schema');
    for (const key of Object.keys(raw)) {
        if (!KNOWN_FIELDS.has(key)) problems.advisories.push(`${key}:dropped`);
    }
    const idPattern = source === 'bundled' ? BUNDLED_ID_PATTERN : ID_PATTERN;
    const id = keepId && typeof raw.id === 'string' && idPattern.test(raw.id) ? raw.id : null;
    if (source === 'bundled' && !id) problems.errors.push('id');

    const title = cleanText(raw.title, SCENARIO_TEXT_CAPS.title, 'title', problems);
    if (!title) problems.errors.push('title:missing');
    const pitch = cleanText(raw.pitch, SCENARIO_TEXT_CAPS.pitch, 'pitch', problems);

    const genreOk = typeof raw.genre === 'string' && (kamige ? hasGenre : hasCampaignGenre)(raw.genre);
    if (!genreOk) problems.errors.push('genre:unknown');
    let secondaryGenre = null;
    if (raw.secondaryGenre !== undefined && raw.secondaryGenre !== null) {
        if (typeof raw.secondaryGenre === 'string' && hasCampaignGenre(raw.secondaryGenre) && raw.secondaryGenre !== raw.genre) {
            secondaryGenre = raw.secondaryGenre;
        } else {
            problems.errors.push('secondaryGenre:unknown');
        }
    }
    const genre = genreOk ? genreFor(raw.genre) : null;

    const length = raw.length === undefined ? 'standard' : raw.length;
    if (!Object.hasOwn(LENGTHS, length)) problems.errors.push('length');
    const recommendedTier = raw.recommendedTier === undefined ? 'alley-cat' : raw.recommendedTier;
    if (!Object.hasOwn(TIERS, recommendedTier)) problems.errors.push('recommendedTier');

    let intensity = genre?.content.defaultIntensity ?? 'mild';
    if (raw.content !== undefined) {
        const wanted = isPlainObject(raw.content) ? raw.content.intensity : undefined;
        if (wanted !== undefined) {
            if (genre && genre.content.allowed.includes(wanted)) intensity = wanted;
            else problems.errors.push('content.intensity');
        }
    }

    const premiseRaw = isPlainObject(raw.premise) ? raw.premise : {};
    if (raw.premise !== undefined && !isPlainObject(raw.premise)) problems.errors.push('premise:type');
    const premise = Object.fromEntries(PREMISE_FIELDS.map(field => [field, cleanText(premiseRaw[field], SCENARIO_TEXT_CAPS[field], `premise.${field}`, problems)]));
    if (!premise.objective) problems.errors.push('premise.objective:missing');

    const notes = cleanText(raw.notes, SCENARIO_TEXT_CAPS.notes, 'notes', problems);
    const locksRaw = isPlainObject(raw.locks) ? raw.locks : {};
    const locks = { genre: locksRaw.genre === true, length: locksRaw.length === true, tier: locksRaw.tier === true };
    const seeds = cleanSeeds(raw.seeds, problems);
    const props = cleanScenarioProps(raw.props, problems);
    let cover = null;
    if (raw.cover !== undefined && raw.cover !== null) {
        if (typeof raw.cover === 'string' && COVER_PATTERN.test(raw.cover)) cover = raw.cover;
        else problems.advisories.push('cover:dropped');
    }
    const basedOn = typeof raw.basedOn === 'string' && (BUNDLED_ID_PATTERN.test(raw.basedOn) || ID_PATTERN.test(raw.basedOn)) ? raw.basedOn : null;
    const prebuiltWorld = typeof raw.prebuiltWorld === 'string' && BUNDLED_ID_PATTERN.test(raw.prebuiltWorld) ? raw.prebuiltWorld : null;

    const scenario = {
        schema: SCENARIO_SCHEMA,
        id,
        source,
        title,
        cover,
        genre: genreOk ? raw.genre : null,
        secondaryGenre,
        pitch,
        length: Object.hasOwn(LENGTHS, length) ? length : 'standard',
        recommendedTier: Object.hasOwn(TIERS, recommendedTier) ? recommendedTier : 'alley-cat',
        content: { intensity },
        premise,
        notes,
        locks,
        seeds,
        ...(props ? { props } : {}),
        prebuiltWorld,
        spoilerSealed: raw.spoilerSealed === true,
        basedOn,
    };
    const errors = [...new Set(problems.errors)];
    return { ok: errors.length === 0, scenario: errors.length ? null : scenario, errors, advisories: [...new Set(problems.advisories)] };
}

export function scenarioHash(scenario) {
    const rest = { ...scenario };
    delete rest.revision;
    delete rest.createdAt;
    delete rest.updatedAt;
    return sha256Hex(canonicalJson(rest));
}

/** The premise-level fields: changing any of these means the world must be rebuilt. */
export function worldShape(scenario) {
    return canonicalJson({
        genre: scenario.genre,
        secondaryGenre: scenario.secondaryGenre ?? null,
        premise: scenario.premise,
        seeds: scenario.seeds ?? null,
    });
}

export function bundledWorldInput(scenario) {
    return worldgenInput({
        genreId: scenario.genre,
        secondaryId: scenario.secondaryGenre ?? null,
        premise: scenario.premise,
        title: scenario.title,
        pitch: scenario.pitch,
        seed: `bundled|${scenario.id}`,
        intensity: scenario.content.intensity,
        cover: scenario.cover,
    });
}

function isWorkroomVoices(voices) {
    return isPlainObject(voices) && Object.keys(voices).length === WORKROOM_PEOPLE.length
        && WORKROOM_PEOPLE.every(id => typeof voices[id] === 'string' && voices[id].trim() && voices[id].length <= 300);
}

function workroomEntry(raw) {
    return raw.workroomVoices === undefined ? {} : { workroomVoices: deepFreeze(raw.workroomVoices) };
}

/**
 * Reads one bundled scenario file and lays its words over the skeleton.
 * @returns {{ok: boolean, errors: string[], scenario?: object, world?: object}}
 */
export function loadBundledFile(file, expectedId) {
    let raw;
    try {
        raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
        return { ok: false, errors: [error?.code === 'ENOENT' ? 'missing' : 'bad_json'] };
    }
    if (!isPlainObject(raw) || raw.schema !== BUNDLED_FILE_SCHEMA) return { ok: false, errors: ['schema'] };
    const checked = sanitiseScenario(raw.scenario, { source: 'bundled' });
    if (!checked.ok) return { ok: false, errors: checked.errors };
    if (checked.advisories.length) return { ok: false, errors: checked.advisories };
    if (expectedId && checked.scenario.id !== expectedId) return { ok: false, errors: ['id:file'] };
    if (raw.workroomVoices !== undefined && !isWorkroomVoices(raw.workroomVoices)) return { ok: false, errors: ['workroom:voices'] };
    if (checked.scenario.id === 'doors-at-six' ? raw.noFights !== true : raw.noFights !== undefined) return { ok: false, errors: ['no-fights'] };
    const scenario = { ...checked.scenario, prebuiltWorld: checked.scenario.id, spoilerSealed: false, basedOn: null };
    const built = authoredWorld(bundledWorldInput(scenario), raw.words, { noFights: raw.noFights });
    if (!built.ok) return { ok: false, errors: built.errors };
    const places = raw.words?.places?.places;
    const worseExits = Array.isArray(places) ? places.map(place => Boolean(place?.worseExit)) : [];
    return { ok: true, errors: [], scenario: deepFreeze(scenario), world: built.world,
        ...workroomEntry(raw),
        ...(raw.words?.extraCast?.length ? { extraCast: deepFreeze(raw.words.extraCast) } : {}),
        ...(raw.words?.encounterLocalFoes === true ? { encounterLocalFoes: true } : {}),
        ...(worseExits.some(Boolean) ? { worseExits: deepFreeze(worseExits) } : {}),
    };
}

/**
 * Loads every bundled scenario. The Lantern Below ships as code; the rest are
 * files. A scenario that fails its checks is not offered.
 */
export function loadBundledScenarios(dir = SCENARIOS_DIR) {
    const entries = {};
    const rejected = [];
    for (const id of BUNDLED_SCENARIO_IDS) {
        if (id === LANTERN_BELOW_SCENARIO.id) {
            entries[id] = Object.freeze({ scenario: LANTERN_BELOW_SCENARIO, world: LANTERN_BELOW_WORLD });
            continue;
        }
        const { ok, errors, ...entry } = loadBundledFile(`${dir}${dir.endsWith('/') ? '' : '/'}${id}.json`, id);
        if (ok) entries[id] = Object.freeze(entry);
        else rejected.push({ id, errors });
    }
    return { entries: Object.freeze(entries), rejected: Object.freeze(rejected) };
}

let bundled = null;

/** Bundled scenarios, built once on first use. */
export function bundledScenarios() {
    bundled ??= loadBundledScenarios();
    return bundled;
}

export function bundledEntry(id) {
    return bundledScenarios().entries[id] ?? null;
}

/**
 * Reads one bundled kamige: a scenario, the words of its card, the words of
 * its world and its written chart. Its premise and description are longer than
 * a campaign's pitch may be, so they sit in `card`.
 * @returns {{ok: boolean, errors: string[], scenario?: object, card?: {premise: string, description: string}, world?: object, routes?: object}}
 */
export function loadKamigeFile(file, expectedId) {
    let raw;
    try {
        raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
        return { ok: false, errors: [error?.code === 'ENOENT' ? 'missing' : 'bad_json'] };
    }
    if (!isPlainObject(raw) || raw.schema !== KAMIGE_FILE_SCHEMA) return { ok: false, errors: ['schema'] };
    const checked = sanitiseScenario(raw.scenario, { source: 'bundled', kamige: true });
    if (!checked.ok) return { ok: false, errors: checked.errors };
    if (checked.advisories.length) return { ok: false, errors: checked.advisories };
    if (expectedId && checked.scenario.id !== expectedId) return { ok: false, errors: ['id:file'] };
    if (raw.workroomVoices !== undefined && !isWorkroomVoices(raw.workroomVoices)) return { ok: false, errors: ['workroom:voices'] };
    const { premise, description } = raw.card ?? {};
    if (![premise, description].every(words => typeof words === 'string' && words.trim())) return { ok: false, errors: ['card'] };
    if (!isPlainObject(raw.kamige?.chart)) return { ok: false, errors: ['kamige:chart'] };
    const unnamed = actionsWithoutSkill(raw.words);
    if (unnamed.length) return { ok: false, errors: unnamed };
    const scenario = { ...checked.scenario, prebuiltWorld: checked.scenario.id, spoilerSealed: false, basedOn: null };
    const built = authoredKamige(bundledWorldInput(scenario), raw.words, raw.kamige, { lengthId: scenario.length, workroom: Boolean(raw.workroomVoices) });
    if (!built.ok) return { ok: false, errors: built.errors };
    return { ok: true, errors: [], scenario: deepFreeze(scenario), card: Object.freeze({ premise, description }), world: built.world, routes: built.routes,
        ...workroomEntry(raw),
        ...(raw.words?.extraCast?.length ? { extraCast: deepFreeze(raw.words.extraCast) } : {}),
    };
}

/** Loads the bundled kamige. One that fails its checks is not offered. */
export function loadBundledKamige(dir = KAMIGE_DIR) {
    return collectBundledKamige(id => loadKamigeFile(path.join(dir, `${id}.json`), id));
}

function collectBundledKamige(load) {
    const entries = {};
    const rejected = [];
    for (const id of BUNDLED_KAMIGE_IDS) {
        const { ok, errors, ...entry } = load(id);
        if (ok) entries[id] = Object.freeze(entry);
        else rejected.push({ id, errors });
    }
    return { entries: Object.freeze(entries), rejected: Object.freeze(rejected) };
}

const checkedKamige = new Map();
let kamige = null;

function checkedKamigeStory(id) {
    if (!checkedKamige.has(id)) checkedKamige.set(id, loadKamigeFile(path.join(KAMIGE_DIR, `${id}.json`), id));
    return checkedKamige.get(id);
}

/** Bundled kamige, built and checked once on first use. */
export function bundledKamige() {
    kamige ??= collectBundledKamige(checkedKamigeStory);
    return kamige;
}

/** The story file of a bundled kamige as written, or null: what 'Build out' starts from. */
export function readKamigeFile(id) {
    if (!BUNDLED_KAMIGE_IDS.includes(id) || !checkedKamigeStory(id).ok) return null;
    return JSON.parse(fs.readFileSync(path.join(KAMIGE_DIR, `${id}.json`), 'utf8'));
}

function startingAlliesFor(scenario) {
    if (scenario?.spoilerSealed) return [];
    const world = scenario?.prebuiltWorld ? bundledEntry(scenario.prebuiltWorld)?.world : null;
    const allies = world?.sealed?.allies ?? [];
    if (!Array.isArray(allies)) return [];
    const seen = new Set();
    const out = [];
    for (const ally of allies) {
        if (!ally?.id || !ally?.name || Number(ally.joinsAct) !== 1) continue;
        const key = String(ally.name).trim().toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
            id: ally.id,
            name: ally.name,
            role: ally.role || 'ally',
            about: ally.about || '',
        });
    }
    return out;
}

/** Card fields the Hall and the gallery show. Sealed scenarios show only the safe few. */
export function scenarioCard(scenario) {
    const base = {
        id: scenario.id,
        source: scenario.source,
        title: scenario.title,
        pitch: scenario.pitch,
        genre: scenario.genre,
        length: scenario.length,
        cover: scenario.cover,
    };
    if (scenario.spoilerSealed) return { ...base, spoilerSealed: true };
    const startingAllies = startingAlliesFor(scenario);
    return {
        ...base,
        secondaryGenre: scenario.secondaryGenre ?? null,
        recommendedTier: scenario.recommendedTier,
        content: clone(scenario.content),
        locks: clone(scenario.locks),
        basedOn: scenario.basedOn ?? null,
        prebuilt: Boolean(scenario.prebuiltWorld),
        ...(startingAllies.length ? { startingAllies } : {}),
        revision: scenario.revision ?? null,
        updatedAt: scenario.updatedAt ?? null,
    };
}

/** What an export file holds: the scenario only, never a world, campaign or seed. */
export function exportScenario(scenario) {
    return {
        schema: SCENARIO_SCHEMA,
        id: scenario.id,
        source: 'user',
        title: scenario.title,
        cover: scenario.cover ?? null,
        genre: scenario.genre,
        secondaryGenre: scenario.secondaryGenre ?? null,
        pitch: scenario.pitch,
        length: scenario.length,
        recommendedTier: scenario.recommendedTier,
        content: clone(scenario.content),
        premise: clone(scenario.premise),
        notes: scenario.notes ?? '',
        locks: clone(scenario.locks),
        seeds: scenario.seeds ? clone(scenario.seeds) : null,
        prebuiltWorld: null,
        spoilerSealed: false,
        basedOn: scenario.basedOn ?? null,
    };
}

export const INTENSITY_RANK = Object.freeze({ mild: 0, dark: 1, grim: 2 });

function intensityRank(card) {
    return INTENSITY_RANK[card?.intensity ?? 'mild'] ?? 0;
}

// Content intensity changes no numbers: Calamity cards above the chosen level
// are swapped for unused cards of the same weight from the genre's own deck.
export function fitIntensity(world, scenario, intensity) {
    const limit = INTENSITY_RANK[intensity] ?? INTENSITY_RANK.grim;
    const cards = world.sealed?.calamities ?? [];
    if (!cards.some(card => intensityRank(card) > limit)) return world;
    const used = new Set(cards.map(card => String(card.id).replace(/^cal-\d+-/, '')));
    const allowed = complicationPool(scenario.genre, { secondaryId: scenario.secondaryGenre ?? null, intensity });
    const fresh = allowed.filter(card => !used.has(card.id));
    world.sealed.calamities = cards.flatMap((card, index) => {
        if (intensityRank(card) <= limit) return [card];
        // Same weight first, unused first; a repeat beats a lighter card.
        const next = fresh.find(other => other.minor === card.minor)
            ?? allowed.find(other => other.minor === card.minor)
            ?? fresh[0] ?? allowed[0];
        if (!next) return [];
        const at = fresh.indexOf(next);
        if (at >= 0) fresh.splice(at, 1);
        return [{
            id: `cal-${String(index + 1).padStart(2, '0')}-${next.id}`,
            stake: next.stake,
            minor: next.minor,
            title: next.title,
            effects: clone(next.effects),
            mustDepict: next.mustDepict,
            intensity: next.intensity ?? 'mild',
        }];
    });
    return world;
}
