// How a build is written (plan 3.2, 3.9): which parts depend on which, which
// parts need another look after a change, the order steps run in, which
// builder job writes each part, which steps may think, and the time each step
// may take. Pure: the job runner (builder/run.js) reads these figures.

import { BUILDER_JOB_IDS, normaliseBuilderSettings, withBuilderConnection } from '../model-routing.js';
import { canonicalJson, sha256Hex } from '../rules/canonical.js';
import { sceneKnowledge } from './kamige-facts.js';
import { PART_IDS, STALE_BEFORE, isEmptyPartValue, partIdsOf } from './model.js';

/** The parts each part is written against. A change upstream makes it 'Needs another look'. */
export const PART_DEPENDENCIES = Object.freeze({
    premise: Object.freeze([]),
    core: Object.freeze(['premise']),
    bible: Object.freeze(['premise']),
    cast: Object.freeze(['premise', 'core']),
    loot: Object.freeze(['premise', 'core']),
    calamities: Object.freeze(['premise', 'core']),
    places: Object.freeze(['premise', 'core', 'cast']),
    finale: Object.freeze(['premise', 'core', 'cast']),
    endings: Object.freeze(['premise', 'core', 'cast']),
    facts: Object.freeze(['premise', 'core', 'cast']),
    ally: Object.freeze(['premise', 'core', 'cast']),
    encounters: Object.freeze(['premise', 'core', 'cast']),
    bestiary: Object.freeze(['premise', 'core', 'encounters']),
    puzzles: Object.freeze(['premise', 'core', 'cast', 'places']),
    opening: Object.freeze(['premise', 'core', 'cast', 'ally']),
    keepsakes: Object.freeze(['premise', 'cast', 'ally']),
});

/** The same for the parts only a kamige has. */
const KAMIGE_DEPENDENCIES = Object.freeze({
    ...PART_DEPENDENCIES,
    scenes: Object.freeze(['premise', 'core', 'cast', 'places']),
    bonds: Object.freeze(['cast']),
    testimonies: Object.freeze(['scenes', 'facts', 'loot', 'cast']),
    talks: Object.freeze(['scenes', 'testimonies', 'bonds']),
    routes: Object.freeze(['bonds', 'scenes', 'endings']),
    loops: Object.freeze(['routes', 'endings']),
    script: Object.freeze(['scenes', 'talks', 'testimonies', 'routes']),
});

export const dependenciesOf = kind => (kind === 'kamige' ? KAMIGE_DEPENDENCIES : PART_DEPENDENCIES);

/** The builder jobs a player can give their own model (plan 1.4). */
export const BUILDER_JOBS = BUILDER_JOB_IDS;

/** Which builder job writes each part. Faction entries in the Bible belong to the cast job. */
export const PART_JOBS = Object.freeze({
    premise: 'questions',
    core: 'plot',
    places: 'world',
    facts: 'world',
    bible: 'world',
    cast: 'cast',
    ally: 'cast',
    calamities: 'plot',
    encounters: 'plot',
    bestiary: 'plot',
    finale: 'plot',
    endings: 'plot',
    loot: 'plot',
    puzzles: 'plot',
    opening: 'opening',
    keepsakes: 'opening',
});
export const BIBLE_FACTION_JOB = 'cast';

/** The same for the parts only a kamige has. */
export const KAMIGE_PART_JOBS = Object.freeze({
    scenes: 'scenes',
    talks: 'scenes',
    testimonies: 'testimony',
    bonds: 'routes',
    routes: 'routes',
    loops: 'routes',
    script: 'script',
});

const jobOfPart = part => (Object.hasOwn(PART_JOBS, part) ? PART_JOBS[part] : Object.hasOwn(KAMIGE_PART_JOBS, part) ? KAMIGE_PART_JOBS[part] : null);

/** Module id of the step that writes each part. */
export const PART_MODULES = Object.freeze(Object.fromEntries(PART_IDS.map(part => [part, `build-${part}`])));

/** Steps that are not one part: deciding what to ask, the Game Master's wording, revisions and the check. */
export const STEP_JOBS = Object.freeze({
    'build-questions': 'questions',
    'build-ask': 'questions',
    'build-review': 'review',
});

/** The only steps 'Let the model think while planning' applies to (plan 3.9, decision 9). */
export const THINKING_MODULES = Object.freeze(['build-questions', 'build-core', 'build-scenes', 'build-review']);

export const ORDINARY_ATTEMPT_MS = 120_000;
export const ORDINARY_STEP_DEADLINE_MS = 300_000;
/** A kamige's longest replies: a script step alone runs to 12,000 tokens. */
export const LONG_MODULES = Object.freeze(['build-scenes', 'build-talks', 'build-testimonies', 'build-script', 'proofread', 'humanise']);
export const LONG_ATTEMPT_MS = 240_000;
export const LONG_STEP_DEADLINE_MS = 540_000;
export const THINKING_ATTEMPT_MS = 600_000;
export const THINKING_STEP_DEADLINE_MS = 900_000;
export const JOB_DEADLINE_MARGIN_MS = 60_000;
export const DEFAULT_STALL_MS = 300_000;
export const THINKING_STALL_MS = 660_000;

/**
 * Lorebook evidence one builder step carries, in tokens, by the context band
 * of the step's model (resolveProsePlan): the highest-ranked entries that fit.
 * Pinned in M6a; the scene budget of 900 tokens is too small for planning.
 */
export const BUILD_LORE_TOKENS = Object.freeze({ small: 2_000, medium: 6_000, large: 16_000 });

/** What to try when a reply held only reasoning (plan 3.9). Never retried without thinking. */
export const REASONING_ONLY_HINT = 'The reply held only reasoning and no text. Raise this profile\'s output limit.';
export const REASONING_ONLY_THINKING_HINT = 'The reply held only reasoning and no text. Raise this profile\'s output limit, or turn off \'Let the model think while planning\'.';

/** The builder job a step belongs to; a revision belongs to the job of its part. */
export function jobForModule(moduleId, part = null) {
    if (Object.hasOwn(STEP_JOBS, moduleId)) return STEP_JOBS[moduleId];
    if (moduleId === 'build-revise') return jobOfPart(part);
    const own = /^build-([a-z]+)$/.exec(String(moduleId ?? ''));
    return own ? jobOfPart(own[1]) : null;
}

/** Whether one step runs with the model's own thinking level: the switch is on and the step is listed. */
export function stepThinks(moduleId, { thinking = false } = {}) {
    return thinking === true && THINKING_MODULES.includes(moduleId);
}

/**
 * How one step is routed, read once from the settings snapshot a job took
 * when it was accepted: the job's chosen model first with the scenario prep
 * chain behind it, and whether the step thinks. A step outside the builder
 * keeps its usual chain. Saved settings are not changed.
 */
export function stepRouting(values, moduleId, part = null) {
    const job = jobForModule(moduleId, part);
    return {
        values: job ? withBuilderConnection(values, job) : values,
        think: stepThinks(moduleId, { thinking: normaliseBuilderSettings(values?.builder).thinking }),
    };
}

/** One step's attempt timeout and whole-step deadline. */
export function stepTiming(moduleId, { thinking = false, part = null } = {}) {
    const think = stepThinks(moduleId, { thinking });
    if (think) return { think, attemptTimeoutMs: THINKING_ATTEMPT_MS, deadlineMs: THINKING_STEP_DEADLINE_MS };
    // A revision takes as long as the part it writes again.
    return LONG_MODULES.includes(moduleId === 'build-revise' && part ? `build-${part}` : moduleId)
        ? { think, attemptTimeoutMs: LONG_ATTEMPT_MS, deadlineMs: LONG_STEP_DEADLINE_MS }
        : { think, attemptTimeoutMs: ORDINARY_ATTEMPT_MS, deadlineMs: ORDINARY_STEP_DEADLINE_MS };
}

/**
 * A job's operation deadline: each group of steps that run together counts
 * once, by its longest member, plus a margin.
 * @param {string[][]} groups module ids, one array per group run in parallel
 */
export function jobDeadlineMs(groups, { thinking = false, part = null } = {}) {
    return groups.reduce((sum, group) => sum + Math.max(0, ...group.map(moduleId => stepTiming(moduleId, { thinking, part }).deadlineMs)), 0) + JOB_DEADLINE_MARGIN_MS;
}

/** The runner's stall timer: longer only for a job that holds a thinking step. */
export function jobStallTimeoutMs(groups, { thinking = false } = {}) {
    return groups.some(group => group.some(moduleId => stepThinks(moduleId, { thinking }))) ? THINKING_STALL_MS : DEFAULT_STALL_MS;
}

/** Every part downstream of the given ones, in the kind's own order. */
export function dependentsOf(parts, kind = 'campaign') {
    const ids = partIdsOf(kind);
    const needs = dependenciesOf(kind);
    const changed = new Set(parts);
    let grew = true;
    while (grew) {
        grew = false;
        for (const part of ids) {
            if (!changed.has(part) && needs[part].some(dep => changed.has(dep))) {
                changed.add(part);
                grew = true;
            }
        }
    }
    return ids.filter(part => changed.has(part) && !parts.includes(part));
}

/** A value without the keys that only say who is who (builder/kamige-names.js withKeys). */
const unkeyed = value => (Array.isArray(value) ? value.map(unkeyed)
    : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).filter(([name]) => name !== 'key').map(([name, item]) => [name, unkeyed(item)])) : value);

const pinnedSampleText = build => String(build.parts.opening?.value?.pinned?.text ?? '').trim();

function sceneKnowledgeBasis(build, scene) {
    if (!scene) return null;
    const knowledge = sceneKnowledge(build)(scene);
    const talks = build.parts.talks?.value?.[scene.id] ?? [];
    const keys = [
        ...talks.map(line => `line:${line.id}`),
        ...(scene.decisions ?? []).flatMap(decision => (decision.options ?? []).map(option => `${decision.id}:${option.id}`)),
    ];
    return {
        relevant: knowledge.relevant,
        opening: knowledge.opening,
        branches: Object.fromEntries(keys.map(key => [key, knowledge.branch(key)])),
        closing: knowledge.closing,
    };
}

/** The hash of the upstream parts one part is written against. */
export function basisFor(build, part) {
    const upstream = Object.fromEntries(dependenciesOf(build.kind)[part].map(dep => {
        const value = build.parts[dep]?.value ?? null;
        return [dep, build.kind === 'kamige' && ['cast', 'places'].includes(dep) ? unkeyed(value) : value];
    }));
    if (build.kind === 'kamige' && ['talks', 'testimonies', 'script'].includes(part)) {
        upstream.pinnedSample = pinnedSampleText(build);
    }
    if (build.kind === 'kamige' && (part === 'talks' || part === 'script')) {
        const scenes = build.parts.scenes?.value?.scenes ?? [];
        upstream.knowledge = Object.fromEntries(scenes.map(scene => [scene.id, sceneKnowledgeBasis(build, scene)]));
    }
    return sha256Hex(canonicalJson(upstream));
}

/**
 * Parts whose upstream changed since they were written. A part with no
 * recorded basis (typed before any basis existed) is never flagged.
 */
export function staleParts(build) {
    return partIdsOf(build.kind).filter(part => {
        const record = build.parts[part];
        if (!record || record.status === 'empty') return false;
        if (part === 'script') return staleScenes(build).length > 0;
        if (!record.basis) return false;
        return record.basis !== basisFor(build, part);
    });
}

export { STALE_BEFORE };
/** Matches no value either, for a part the player locked or changed back meanwhile. */
const TOUCHED_BEFORE = '1'.repeat(64);

/** The 'before' of a late suggestion: the hash read, unless only that would leave an outdated suggestion looking fresh. */
export function lateBefore(read, now, { moved = false, touched = false }) {
    if (now !== read) return read;
    return moved ? STALE_BEFORE : touched ? TOUCHED_BEFORE : read;
}

/** What the script of one scene is written against: the scene, its lines, its hearing or question, its route choice, relevant facts, earlier reveals and pinned sample. */
export function sceneBasisFor(build, id) {
    const value = part => build.parts[part].value;
    const scene = value('scenes').scenes.find(entry => entry.id === id) ?? null;
    const { testimonies, deductions } = value('testimonies');
    const { lock } = value('routes');
    return sha256Hex(canonicalJson({
        scene,
        talks: value('talks')[id] ?? null,
        testimony: testimonies.find(entry => entry.id === scene?.testimony) ?? null,
        deduction: deductions.find(entry => entry.id === scene?.deduction) ?? null,
        lock: lock.scene === id ? lock : null,
        pinnedSample: pinnedSampleText(build),
        knowledge: sceneKnowledgeBasis(build, scene),
    }));
}

/**
 * The build with a basis for every scene its script has. A scene whose script is as it was in
 * `before` keeps the basis it had: saving one scene again says nothing about the others.
 * `explicit`, when passed, supplies request-time bases so a late write never masquerades as fresh.
 */
export function withSceneBasis(build, before = null, explicit = null) {
    const record = build.kind === 'kamige' ? build.parts.script : null;
    if (!record || record.status === 'empty') return build;
    const old = before?.parts.script;
    const same = id => old?.sceneBasis?.[id] && canonicalJson(old.value.scenes[id]) === canonicalJson(record.value.scenes[id]);
    const sceneBasis = Object.fromEntries(Object.keys(record.value.scenes).map(id => [
        id, explicit?.[id] ?? record.sceneBasis?.[id] ?? (same(id) ? old.sceneBasis[id] : sceneBasisFor(build, id)),
    ]));
    return { ...build, parts: { ...build.parts, script: { ...record, sceneBasis } } };
}

/** The scenes of a written script that changed after their words were written. */
export function staleScenes(build) {
    const { sceneBasis = {} } = (build.kind === 'kamige' && build.parts.script) || {};
    return Object.keys(sceneBasis).filter(id => sceneBasis[id] !== sceneBasisFor(build, id));
}

/** The build with every part from staleParts() and any waiting proposal whose dependencies moved marked 'stale'. Nothing is rewritten. */
export function markStale(build) {
    const stale = new Set(staleParts(build));
    const parts = stale.size
        ? Object.fromEntries(partIdsOf(build.kind).map(part => [part, stale.has(part) ? { ...build.parts[part], status: 'stale' } : build.parts[part]]))
        : build.parts;
    let proposalChanged = false;
    const proposals = (build.proposals ?? []).map(item => {
        if (item.stale) return item;
        const sceneMoved = build.kind === 'kamige' && item.part === 'script' && item.sceneBasis && Object.keys(item.sceneBasis).length
            ? Object.entries(item.sceneBasis).some(([sceneId, hash]) => sceneBasisFor(build, sceneId) !== hash)
            : false;
        const basisMoved = Boolean(item.basis && !(build.kind === 'kamige' && item.part === 'script' && item.sceneBasis && Object.keys(item.sceneBasis).length) && item.basis !== basisFor(build, item.part));
        if (!sceneMoved && !basisMoved) return item;
        proposalChanged = true;
        return { ...item, stale: true };
    });
    if (!stale.size && !proposalChanged) return build;
    return { ...build, parts, proposals };
}

/**
 * Groups of parts in the order they can be written: each group needs only
 * parts from earlier groups, so the parts inside one group run together.
 * @param {string[]} parts the parts to write
 */
export function stepOrder(parts, kind = 'campaign') {
    const needs = dependenciesOf(kind);
    const wanted = partIdsOf(kind).filter(part => parts.includes(part));
    const depth = new Map();
    const depthOf = part => {
        if (!depth.has(part)) depth.set(part, needs[part].reduce((max, dep) => Math.max(max, depthOf(dep) + 1), 0));
        return depth.get(part);
    };
    const groups = [];
    for (const part of wanted) {
        const at = depthOf(part);
        (groups[at] ??= []).push(part);
    }
    return groups.filter(Boolean);
}

/** The parts 'Write the campaign' fills: empty and unlocked, never edited or locked ones. */
export function partsToWrite(build, parts = partIdsOf(build.kind)) {
    return partIdsOf(build.kind).filter(part => parts.includes(part)
        && build.parts[part]?.locked !== true
        && build.parts[part]?.status === 'empty'
        && isEmptyPartValue(part, build.parts[part]?.value));
}
