// The 'write' action for a kamige (plan 2.5, 3.10): the world first, then the
// chapters, which code lays out, then the words of everything that hangs on
// them. Lines and scripts take several steps, each saved by itself, so a
// stopped or failed run keeps every finished one and a retry fills the gaps.
//
// A step is saved only while the part still holds what this run last saw or
// wrote. Otherwise its words wait in one suggestion beside the player's own.

import { uiText } from '../../../public/scripts/ui-text.js';
import { runParallelSteps } from '../concurrency.js';
import { kamigeModule, kamigeSteps, mergeKamigeStep, SCRIPT_SCENES_PER_STEP, wordless } from '../modules/build-kamige.js';
import { checkQuestions, exactFindings, kamigeCheckModule } from '../modules/build-kamige-check.js';
import { kamigePolishModule, POLISH_PASSES } from '../modules/build-polish.js';
import { kamigeReviseModule } from '../modules/build-revise.js';
import { KAMIGE_TABLES } from '../rules/tables/kamige-v1.js';
import { StoreError } from '../store/paths.js';
import { buildSkeleton, missingParts } from './compile.js';
import { draftFrame, puzzleCounts, withFactIds } from './kamige-draft.js';
import { framedBrief, kamigeFrame } from './kamige-frame.js';
import { kamigeSettings } from './kamige-parts.js';
import { partNames } from './kamige-reasons.js';
import { BUILD_COUNTS, emptyPartValue, isEmptyPartValue, makeProposal, partIdsOf, requiredParts, setPart, valueHash } from './model.js';
import { STALE_BEFORE, basisFor, dependenciesOf, lateBefore, markStale, sceneBasisFor, stepOrder, withSceneBasis } from './plan.js';

export const NEEDS_HEARING_MESSAGE = 'No scene has a hearing yet. Add a testimony on the Puzzles tab first.';

export const NOTHING_CHANGED_MESSAGE = 'The model changed nothing in this part. Say more plainly what should change, then ask again.';

const POLISHED = uiText('The Proofreader went over the wording. Ids, points and outcomes are untouched.');
const POLISHED_LINES = uiText('The Proofreader and the Dialogue Humaniser went over the wording. Ids, points and outcomes are untouched.');

/** What the layout of the chapters fills with blanks. */
const LAID_OUT = Object.freeze(['scenes', 'endings', 'routes', 'talks', 'testimonies']);
/** Steps of one part that run at the same time. */
const SIDE_BY_SIDE = 3;
const MANY_STEPS = Object.freeze(['talks', 'script']);
const STAGES = Object.freeze([
    ['scenes'],
    ['endings', 'bonds', 'testimonies'],
    ['routes', 'talks'],
    ['loops'],
    ['script'],
    ['opening', 'keepsakes'],
    ['puzzles'],
]);
const STEPS_AT_ONCE = 3;

function usedParts(build) {
    const { focus, bonds, loops, script, systems } = kamigeSettings(build);
    const left = new Set([
        'ally',
        ...(systems?.calamities ? [] : ['calamities']),
        ...(systems?.fights ? [] : ['encounters', 'bestiary']),
        ...(focus === 'romance' ? ['loot', 'testimonies'] : []),
        ...(bonds ? [] : ['bonds', 'routes']),
        ...(bonds && loops ? [] : ['loops']),
        ...(script === 'ahead' ? [] : ['script']),
    ]);
    return partIdsOf(build.kind).filter(part => !left.has(part));
}

/**
 * Whether a run may write into a part: it holds no word yet, or only a model's with blanks left.
 * A run that finishes a kamige for play also fills the scenes missing from a script written by hand.
 */
function writable(build, part, finish = false) {
    const record = build.parts[part];
    if (record.locked) return false;
    if (record.status === 'empty' || wordless(part, build)) return true;
    return MANY_STEPS.includes(part) && (record.by?.kind === 'model' || (finish && part === 'script')) && kamigeSteps(part, build).length > 0;
}

/** Whether every line is gone although scenes cannot go on without some of them. */
export function linesMissing(build) {
    return build.parts.talks?.status === 'empty' && build.parts.scenes.value.scenes.some(scene => (scene.required ?? [])
        .some(id => !(build.parts.talks.value[scene.id] ?? []).some(line => line.id === id)));
}

/** The parts that hold nothing and that a kamige cannot be played without. */
export const emptyParts = build => [...missingParts(build), ...(linesMissing(build) ? ['talks'] : [])];

/**
 * The parts Play still needs written: required ones that are empty, and ones that hold only some of
 * their words. Laying out the scenes also lays out lines without words, so those are written with them.
 */
export function unfinishedParts(build) {
    const missing = emptyParts(build);
    const required = requiredParts(build);
    const lines = part => part === 'talks' && (missing.includes('scenes') || build.parts.talks.status !== 'empty');
    return partIdsOf(build.kind).filter(part => missing.includes(part) || ((required.includes(part) || lines(part)) && writable(build, part, true)));
}

const emptied = build => ({
    ...build,
    parts: {
        ...build.parts,
        ...Object.fromEntries(LAID_OUT.map(part => [part, { ...build.parts[part], value: emptyPartValue(part, build.kind), status: 'empty' }])),
    },
});

/** What the laid-out parts refer to each other by. */
const SHAPES = Object.freeze({
    scenes: ({ scenes }) => scenes.map(({ id, act, kind, route, decisions }) => [id, act, kind, route ?? null, (decisions ?? []).map(({ id: asked, options }) => [asked, options.map(option => option.id)])]),
    endings: endings => endings.map(({ id, when }) => [id, when ?? null]),
    routes: ({ routes }) => routes.map(({ id, npc }) => [id, npc]),
    testimonies: ({ testimonies, deductions }) => [...testimonies, ...deductions].map(({ id, scene }) => [id, scene]),
});

/** The laid-out parts this kind of story cannot be played without. */
const framedParts = build => [...requiredParts(build).filter(part => SHAPES[part]), ...(linesMissing(build) ? ['talks'] : [])];

/** The laid-out parts a run was asked to fill that hold nothing, while others of them hold something. */
function layoutGaps(build) {
    const framed = framedParts(build);
    const gaps = framed.filter(part => isEmptyPartValue(part, build.parts[part].value));
    return gaps.length && (gaps.length < framed.length || !LAID_OUT.every(part => wordless(part, build))) ? gaps : [];
}

/** The plain layout's lines for the people each scene has now, or null when a line some scene needs is not among them. */
function linesFor(scenes, talks) {
    const lines = Object.fromEntries(scenes.map(scene => [scene.id, (talks[scene.id] ?? []).filter(line => scene.present.includes(line.npc))]).filter(([, said]) => said.length));
    return scenes.every(scene => (scene.required ?? []).every(id => lines[scene.id]?.some(line => line.id === id))) ? lines : null;
}

/** Those gaps out of the plain layout, or null when the parts beside them were laid out by hand. */
function gapFillers(build, gm = null, invited = []) {
    const gaps = layoutGaps(build);
    if (!gaps.length || gaps.some(part => build.parts[part].locked)) return null;
    try {
        const { parts } = draftFrame(emptied(build), { gm, invited });
        const fits = framedParts(build).filter(part => !gaps.includes(part))
            .every(part => valueHash(SHAPES[part](parts[part])) === valueHash(SHAPES[part](build.parts[part].value)));
        const lines = gaps.includes('talks') ? linesFor(build.parts.scenes.value.scenes, parts.talks) : parts.talks;
        return fits && lines ? Object.fromEntries(gaps.map(part => [part, part === 'talks' ? lines : parts[part]])) : null;
    } catch {
        return null;
    }
}

/** The build with its missing lines laid out and worded for a trial, so that the scenes around them can be judged. */
export function withPlainLines(build, { gm = null, invited = [] } = {}) {
    const talks = linesMissing(build) ? gapFillers(build, gm, invited)?.talks : null;
    if (!talks) return build;
    const value = Object.fromEntries(Object.entries(talks).map(([scene, lines]) => [scene, lines.map(line => ({ ...line, label: '-', gist: '-' }))]));
    return { ...build, parts: { ...build.parts, talks: { ...build.parts.talks, value, status: 'drafted' } } };
}

/** Whether the chapters name facts by ids somebody gave them by hand. New facts are only ever called fact-1, fact-2 and so on. */
function namesOwnFacts(value) {
    if (!value || typeof value !== 'object') return false;
    const named = [value.fact, value.carried, value.reveals, value.type === 'fact.reveal' ? value.id : null];
    return named.some(id => typeof id === 'string' && id && !/^fact-\d+$/.test(id)) || Object.values(value).some(namesOwnFacts);
}

/** Empty parts that only a person can fill, because the chapters around them were laid out by hand. */
function byHand(build, gm, invited) {
    // The plain layout is built on the facts, so without them it is not known yet whether the rest fits.
    if (isEmptyPartValue('facts', build.parts.facts.value)) return LAID_OUT.some(part => namesOwnFacts(build.parts[part].value)) ? ['facts'] : [];
    const gaps = layoutGaps(build);
    return gaps.length && !gapFillers(build, gm, invited) ? gaps : [];
}

const byHandMessage = gaps => `Still empty: ${partNames(gaps)}. The chapters around it were laid out by hand, so it has to be filled in by hand too. Open Kamige Maker and write it there.`;

/** Whether code still has to lay out the chapters. A layout somebody changed by hand is kept. */
function needsLayout(build, gm = null, invited = []) {
    if (gapFillers(build, gm, invited)) return true;
    if (build.parts.scenes.status === 'empty') return true;
    if (!LAID_OUT.every(part => wordless(part, build) && !build.parts[part].locked)) return false;
    try {
        return valueHash(kamigeFrame(emptied(build), { gm, invited }).parts.scenes) === valueHash(build.parts.scenes.value);
    } catch {
        return false;
    }
}

function layOut(current, at, gm = null, invited = []) {
    const fillers = gapFillers(current, gm, invited);
    if (fillers) {
        const filled = Object.entries(fillers).reduce((next, [part, value]) => setPart(next, part, value, {
            by: { kind: 'model', label: '' }, at, basis: basisFor(next, part), status: 'drafted',
        }), structuredClone(current));
        return markStale(withSceneBasis(filled, current));
    }
    if (!LAID_OUT.every(part => wordless(part, current) && !current.parts[part].locked)) {
        throw new StoreError(409, 'frame_not_empty', uiText('The scenes, routes or endings already hold something. Empty them first, then lay out the chapters again.'));
    }
    const { parts, brief } = draftFrame(emptied(current), { gm, invited });
    let next = structuredClone(current);
    next.brief.kamige = framedBrief(current, brief);
    for (const part of ['facts', ...LAID_OUT].filter(name => parts[name])) {
        if (valueHash(parts[part]) === valueHash(next.parts[part].value)) continue;
        const by = part === 'facts' && next.parts.facts.by ? next.parts.facts.by : { kind: 'model', label: '' };
        next = setPart(next, part, parts[part], { by, at, basis: basisFor(next, part), status: part === 'facts' ? next.parts.facts.status : 'drafted' });
    }
    return markStale(withSceneBasis(next, current));
}

/** How many steps a part takes; an estimate while the chapters are not laid out. */
function stepsOf(part, build, laidOut) {
    if (!MANY_STEPS.includes(part) || laidOut) return kamigeSteps(part, build);
    if (part === 'talks') return [1, 2, 3];
    const { bonds, bonded } = kamigeSettings(build);
    const perChapter = KAMIGE_TABLES.scenes[build.parts.premise.value.length] ?? Math.min(...Object.values(KAMIGE_TABLES.scenes));
    const routes = bonds ? Math.max(bonded?.length ?? 0, KAMIGE_TABLES.bonded.min) + 1 : 1;
    return Array.from({ length: Math.ceil(perChapter * (2 + routes) / SCRIPT_SCENES_PER_STEP) + 1 });
}

function stagesOf(parts) {
    const late = new Set(STAGES.flat());
    return [...stepOrder(parts.filter(part => !late.has(part)), 'kamige'), ...STAGES.map(stage => stage.filter(part => parts.includes(part)))]
        .filter(stage => stage.length);
}

/** One stage as groups of steps that run side by side. */
function groupsOf(stage, build, laidOut) {
    const steps = stage.flatMap(part => stepsOf(part, build, laidOut).map(step => ({ part, step })));
    if (!stage.some(part => MANY_STEPS.includes(part))) return steps.length ? [steps] : [];
    return Array.from({ length: Math.ceil(steps.length / STEPS_AT_ONCE) }, (_, at) => steps.slice(at * STEPS_AT_ONCE, (at + 1) * STEPS_AT_ONCE));
}

const labelOf = step => (Array.isArray(step) ? step.join('-') : String(step ?? 'all'));
const polishStepKey = (part, pass, step) => `${part}:${pass}:${labelOf(step)}`;

function serializeQueue() {
    let tail = Promise.resolve();
    return fn => {
        const next = tail.then(fn, fn);
        tail = next.catch(() => {});
        return next;
    };
}

/** Steps a polish pass will cover for `part`: whole part once laid out, estimated count before layout. */
function polishStepsOf(part, build, laidOut) {
    return laidOut ? kamigeSteps(part, build, true, { all: true }) : stepsOf(part, build, false);
}

/** All per-item polish keys expected for `part` across its editors. */
function expectedPolishKeys(part, build) {
    const steps = kamigeSteps(part, build, true);
    return POLISH_PASSES[part].flatMap(pass => {
        if (part !== 'script') return steps.map(step => polishStepKey(part, pass, step));
        return steps.flatMap(step => (Array.isArray(step) ? step.map(sceneId => `${part}:${pass}:${sceneId}`) : [polishStepKey(part, pass, step)]));
    });
}

/** Keys retired by one finished polish step (only valid scenes on a partial script reply). */
function completedPolishKeys(part, pass, step, model) {
    const missing = new Set(Array.isArray(model?.missing) ? model.missing : []);
    if (part === 'script' && Array.isArray(step)) {
        return step.filter(sceneId => !missing.has(sceneId)).map(sceneId => `${part}:${pass}:${sceneId}`);
    }
    return missing.size ? [] : [polishStepKey(part, pass, step)];
}

/** Pure merge of persisted polish queue state without clobbering unrelated parts. */
function mergePolish(currentPolish, { upsert = {}, addDone = [], clearDoneFor = [], retire = [] } = {}) {
    const parts = { ...(currentPolish?.parts ?? {}) };
    const done = new Set(Array.isArray(currentPolish?.done) ? currentPolish.done : []);
    for (const part of clearDoneFor) {
        for (const key of [...done]) if (key.startsWith(`${part}:`)) done.delete(key);
    }
    for (const [part, entry] of Object.entries(upsert)) parts[part] = structuredClone(entry);
    for (const key of addDone) done.add(key);
    for (const part of retire) {
        delete parts[part];
        for (const key of [...done]) if (key.startsWith(`${part}:`)) done.delete(key);
    }
    return Object.keys(parts).length ? { parts, done: [...done] } : null;
}

/** The polish pass over what a run writes: per part and editor, groups of steps side by side. */
function polishGroups(parts, build, stepsFor, done = null) {
    if (!kamigeSettings(build).polish) return [];
    return Object.keys(POLISH_PASSES).filter(part => parts.includes(part)).flatMap(part => POLISH_PASSES[part].flatMap(pass => {
        const raw = stepsFor(part);
        let steps;
        if (part === 'script' && done?.size) {
            const sceneIds = raw.filter(Array.isArray).flat().filter(sceneId => !done.has(`${part}:${pass}:${sceneId}`));
            const chunks = Array.from({ length: Math.ceil(sceneIds.length / 3) }, (_, at) => sceneIds.slice(at * 3, (at + 1) * 3));
            const extras = raw.filter(step => !Array.isArray(step) && !done.has(polishStepKey(part, pass, step)));
            steps = [...chunks, ...extras].map(step => ({ part, pass, step }));
        } else {
            steps = raw
                .filter(step => !done?.has(polishStepKey(part, pass, step)))
                .map(step => ({ part, pass, step }));
        }
        return Array.from({ length: Math.ceil(steps.length / SIDE_BY_SIDE) }, (_, at) => steps.slice(at * SIDE_BY_SIDE, (at + 1) * SIDE_BY_SIDE));
    }));
}

/** Saved polish work still left to finish after an interrupted run. */
function pendingPolishOf(build, asked = null, exclude = new Set()) {
    if (!kamigeSettings(build).polish || !build.polish?.parts) return { parts: {}, done: new Set(), groups: [] };
    const done = new Set(Array.isArray(build.polish.done) ? build.polish.done : []);
    const kept = {};
    for (const part of Object.keys(POLISH_PASSES)) {
        if (exclude.has(part) || (asked && !asked.includes(part))) continue;
        const entry = build.polish.parts[part];
        if (!entry) continue;
        if (part === 'script' && kamigeSteps('script', build, false).length > 0) continue;
        const record = build.parts[part];
        if (!record || record.locked || record.status === 'empty' || valueHash(record.value) !== entry.hash) continue;
        const remaining = polishGroups([part], build, name => kamigeSteps(name, build, true), done);
        if (remaining.length) kept[part] = entry;
    }
    const groups = polishGroups(Object.keys(kept), build, part => kamigeSteps(part, build, true), done);
    return { parts: kept, done, groups };
}

/** The parts a run would write and its model steps, as groups of module ids. Pure. */
export function planKamigeWrite(build, asked = null, gm = null, invited = [], finish = false) {
    const gaps = finish ? byHand(build, gm, invited) : [];
    if (gaps.length) throw new StoreError(409, 'laid_out_by_hand', byHandMessage(gaps));
    const laidOut = !needsLayout(build, gm, invited);
    const parts = usedParts(build).filter(part => (!asked || asked.includes(part)) && writable(build, part, finish));
    const groups = stagesOf(parts).flatMap(stage => groupsOf(stage, build, laidOut));
    const written = parts.filter(part => groups.some(group => group.some(step => step.part === part)));
    const resumed = pendingPolishOf(build, asked, new Set(written));
    const resumedParts = Object.keys(resumed.parts);
    return {
        parts: [...written, ...resumedParts],
        groups: [
            ...groups.map(group => group.map(({ part }) => `build-${part}`)),
            ...polishGroups(written, build, part => polishStepsOf(part, build, laidOut), new Set(build.polish?.done ?? [])).map(group => group.map(({ pass }) => pass)),
            ...resumed.groups.map(group => group.map(({ pass }) => pass)),
        ],
    };
}

/** A script step's share without what the script already holds: those words stay as they are. */
function onlyMissing(part, held, share) {
    if (part !== 'script') return share;
    const open = (now = {}, next = {}, has) => Object.fromEntries(Object.entries(next).filter(([key]) => !has(now[key])));
    return {
        scenes: open(held.scenes, share.scenes, scene => scene?.lines?.length),
        earlyEndings: open(held.earlyEndings, share.earlyEndings, ending => ending?.lines?.length),
        hearts: open(held.hearts, share.hearts, lines => lines?.length),
    };
}

function scriptDeltaOf(share) {
    const scenes = share?.scenes && typeof share.scenes === 'object' ? { ...share.scenes } : {};
    const earlyEndings = Object.fromEntries(
        Object.entries(share?.earlyEndings ?? {}).filter(([, entry]) => Boolean(entry?.title?.trim() || entry?.lines?.length)),
    );
    const hearts = share?.hearts && typeof share.hearts === 'object' ? { ...share.hearts } : {};
    return { scenes, earlyEndings, hearts };
}

function existingScriptDelta(proposal) {
    if (!proposal?.after) return { scenes: {}, earlyEndings: {}, hearts: {} };
    const pick = (map, keys) => Object.fromEntries(keys.filter(k => Object.hasOwn(map ?? {}, k)).map(k => [k, map[k]]));
    if (proposal.only) {
        return {
            scenes: pick(proposal.after.scenes, proposal.only.scenes ?? []),
            earlyEndings: pick(proposal.after.earlyEndings, proposal.only.earlyEndings ?? []),
            hearts: pick(proposal.after.hearts, proposal.only.hearts ?? []),
        };
    }
    return scriptDeltaOf(proposal.after);
}

function diffScriptDelta(base, candidate) {
    const out = { scenes: {}, earlyEndings: {}, hearts: {} };
    for (const bucket of ['scenes', 'earlyEndings', 'hearts']) {
        const before = base?.[bucket] ?? {};
        const after = candidate?.[bucket] ?? {};
        for (const [key, val] of Object.entries(after)) {
            if (!Object.hasOwn(before, key) || valueHash(val) !== valueHash(before[key])) {
                out[bucket][key] = val;
            }
        }
    }
    return out;
}

function deltaHasChanges(delta) {
    return Object.keys(delta?.scenes ?? {}).length > 0
        || Object.keys(delta?.earlyEndings ?? {}).length > 0
        || Object.keys(delta?.hearts ?? {}).length > 0;
}

function mergeScriptProposal(currentValue, existingProposal, delta) {
    const prev = existingScriptDelta(existingProposal);
    const nextDelta = scriptDeltaOf(delta);
    const scenes = { ...prev.scenes, ...nextDelta.scenes };
    const earlyEndings = { ...prev.earlyEndings, ...nextDelta.earlyEndings };
    const hearts = { ...prev.hearts, ...nextDelta.hearts };
    const onlyKeys = {
        scenes: Object.keys(scenes),
        earlyEndings: Object.keys(earlyEndings),
        hearts: Object.keys(hearts),
    };
    const only = (onlyKeys.scenes.length || onlyKeys.earlyEndings.length || onlyKeys.hearts.length) ? onlyKeys : null;
    const after = {
        scenes: { ...(currentValue?.scenes ?? {}), ...scenes },
        hearts: { ...(currentValue?.hearts ?? {}), ...hearts },
        earlyEndings: { ...(currentValue?.earlyEndings ?? {}), ...earlyEndings },
    };
    return { after, only, delta: { scenes, earlyEndings, hearts } };
}

function withQueuedPolish(build, part, jobId) {
    if (!kamigeSettings(build).polish || !POLISH_PASSES[part] || build.parts[part]?.locked) return build;
    const record = build.parts[part];
    const current = build.polish && typeof build.polish === 'object' ? build.polish : { parts: {}, done: [] };
    const done = (current.done ?? []).filter(key => !key.startsWith(`${part}:`));
    const proposalId = `polish-${part}-${jobId}`.toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 40);
    return {
        ...build,
        polish: {
            parts: {
                ...(current.parts ?? {}),
                [part]: {
                    hash: valueHash(record.value),
                    basis: basisFor(build, part),
                    proposalId,
                    ...(part === 'script' ? { sceneBasis: Object.fromEntries(Object.keys(record.value.scenes).map(sceneId => [sceneId, sceneBasisFor(build, sceneId)])) } : {}),
                },
            },
            done,
        },
    };
}

/**
 * Writes the parts. `run` hands over the job's own helpers from run.js.
 * @param {object} run
 */
export async function writeKamige(run) {
    const { root, id, job, parts, gm = null, invited = [], finish = false, read, report, progress, raised, runStep, partCtx, checkpoint, withInterview, revalidateChecks, failureOf, stopIfAbandoned, touch, now, concurrency } = run;
    const blocked = new Set();
    const written = new Set();
    /** What this run last saw or wrote of a part, and the suggestion it has going for one. */
    const latest = {};
    const stages = stagesOf(parts);
    // A sealed build says which part failed and why, never which scene or in whose words.
    const { sealed } = read();
    const failed = (part, { scenes, detail, ...failure }) => {
        blocked.add(part);
        progress.parts[part] = 'failed';
        report.failed.push({ part, ...failure, ...(!sealed && { ...(scenes && { scenes }), ...(detail && { detail }) }) });
    };

    async function layOutChapters() {
        const current = read();
        const counts = puzzleCounts(current);
        const neededFacts = counts.hearings + counts.questions;
        const knownFacts = withFactIds(current.parts.facts.value).filter(fact => fact?.id && String(fact.text ?? '').trim()).length;
        const missingPrereq = ['premise', 'core', 'cast', 'places'].some(dep => blocked.has(dep) && wordless(dep, current))
            || (neededFacts > 0 && blocked.has('facts') && knownFacts < neededFacts);
        if (missingPrereq) {
            const waiting = parts.filter(part => [...LAID_OUT, 'script', 'loops'].includes(part) && !blocked.has(part));
            for (const part of waiting) {
                blocked.add(part);
                report.waiting.push(part);
                progress.parts[part] = 'waiting-on-failed';
            }
            return false;
        }
        try {
            const saved = await checkpoint(root, id, latestBuild => (needsLayout(latestBuild, gm, invited) ? layOut(latestBuild, now(), gm, invited) : null), now());
            if (saved) report.revision = saved.revision;
            return true;
        } catch (error) {
            if (error?.status === 404) throw error;
            const waiting = parts.filter(part => [...LAID_OUT, 'script', 'loops'].includes(part) && !blocked.has(part));
            waiting.forEach(part => blocked.add(part));
            const [first, ...rest] = waiting;
            if (first) failed(first, { reason: error?.code ?? 'checks_failed', detail: String(error?.message ?? '').slice(0, 300) });
            for (const part of rest) {
                report.waiting.push(part);
                progress.parts[part] = 'waiting-on-failed';
            }
            return false;
        }
    }

    async function save({ part, share, coverage, questions = [], characterChecks = [], by, snapshot = null }) {
        let wrote = false;
        let suggested = false;
        let skipped = null;
        let nextSuggestedValue = null;
        const at = now();
        const liveChecks = !sealed && characterChecks.length && revalidateChecks
            ? await revalidateChecks(read(), characterChecks)
            : { checks: characterChecks, reconcile: null };
        const withRaised = next => {
            const synced = liveChecks.reconcile ? liveChecks.reconcile(next) : next;
            return !sealed && withInterview && (questions.length || liveChecks.checks.length)
                ? withInterview(synced, { step: 'write', questions, characterChecks: liveChecks.checks, mergeOpen: true }).build
                : synced;
        };
        const saved = await checkpoint(root, id, current => {
            const record = current.parts[part];
            const seen = latest[part];
            const locked = record.locked;
            const edited = valueHash(record.value) !== seen.hash;
            const proposalId = `${part}-${job.id}`.toLowerCase().slice(0, 40);
            const existing = current.proposals.find(item => item.id === proposalId);
            const others = current.proposals.filter(item => item.id !== proposalId);

            if (part === 'script' && snapshot?.sceneBasis && Object.keys(share.scenes ?? {}).length && !locked && !edited && !seen.suggested) {
                const entries = Object.entries(share.scenes ?? {});
                const freshEntries = entries.filter(([sceneId]) => sceneBasisFor(current, sceneId) === snapshot.sceneBasis[sceneId]);
                const staleEntries = entries.filter(([sceneId]) => sceneBasisFor(current, sceneId) !== snapshot.sceneBasis[sceneId]);
                let next = current;
                if (freshEntries.length) {
                    const freshShare = { scenes: Object.fromEntries(freshEntries) };
                    const freshBases = Object.fromEntries(freshEntries.map(([sceneId]) => [sceneId, snapshot.sceneBasis[sceneId]]));
                    next = setPart(next, part, mergeKamigeStep(part, next.parts[part].value, freshShare), { by, at, basis: snapshot.basis, status: 'drafted' });
                    next = withQueuedPolish(markStale(withSceneBasis(next, current, freshBases)), part, job.id);
                    wrote = true;
                }
                const nextExisting = next.proposals.find(item => item.id === proposalId);
                if (staleEntries.length) {
                    const nextOthers = next.proposals.filter(item => item.id !== proposalId);
                    if (nextOthers.length >= BUILD_COUNTS.proposals) {
                        skipped = 'too_many_suggestions';
                        return wrote ? withRaised(next) : null;
                    }
                    suggested = true;
                    const merged = mergeScriptProposal(next.parts.script.value, nextExisting, { scenes: Object.fromEntries(staleEntries) });
                    return withRaised(makeProposal({ ...next, proposals: nextOthers }, {
                        id: proposalId, part, after: merged.after, only: merged.only,
                        coverage, by, at, jobId: job.id, late: true, before: STALE_BEFORE,
                        questions: [...new Set([...(nextExisting?.questions ?? []), ...questions.map(question => question.plain)])],
                    }));
                }
                if (wrote && nextExisting) {
                    const nextOthers = next.proposals.filter(item => item.id !== proposalId);
                    const merged = mergeScriptProposal(next.parts.script.value, nextExisting, {});
                    return withRaised(makeProposal({ ...next, proposals: nextOthers }, {
                        id: proposalId, part, after: merged.after, only: merged.only,
                        coverage: nextExisting.coverage, by: nextExisting.by, at: nextExisting.at, jobId: nextExisting.jobId, late: true, before: STALE_BEFORE,
                        questions: nextExisting.questions,
                    }));
                }
                return wrote ? withRaised(next) : null;
            }

            const upstreamChanged = part === 'script' && snapshot?.sceneBasis && Object.keys(snapshot.sceneBasis).length
                ? Object.entries(snapshot.sceneBasis).some(([sceneId, hash]) => sceneBasisFor(current, sceneId) !== hash)
                : Boolean(snapshot?.basis && basisFor(current, part) !== snapshot.basis);
            if (!locked && !edited && !seen.suggested && !upstreamChanged) {
                wrote = true;
                const next = setPart(current, part, mergeKamigeStep(part, record.value, share), { by, at, basis: snapshot?.basis ?? basisFor(current, part), status: 'drafted' });
                return withRaised(withQueuedPolish(markStale(withSceneBasis(next, current, snapshot?.sceneBasis ?? null)), part, job.id));
            }
            if (others.length >= BUILD_COUNTS.proposals) {
                skipped = 'too_many_suggestions';
                return null;
            }
            suggested = true;
            const merged = part === 'script' ? mergeScriptProposal(record.value, existing, share) : null;
            nextSuggestedValue = merged ? merged.after : mergeKamigeStep(part, seen.value, share);
            return withRaised(makeProposal({ ...current, proposals: others }, {
                id: proposalId, part, after: nextSuggestedValue, ...(merged ? { only: merged.only } : {}),
                coverage, by, at, jobId: job.id, late: true,
                // A locked part or changed dependency may leave this part's own value untouched; its suggestion is stale all the same.
                before: lateBefore(seen.hash, valueHash(record.value), { moved: upstreamChanged || existing?.before === STALE_BEFORE, touched: true }),
                questions: [...new Set([...(existing?.questions ?? []), ...questions.map(question => question.plain)])],
            }));
        }, at);
        if (saved) report.revision = saved.revision;
        if (wrote) {
            const { value } = read().parts[part];
            latest[part] = { ...latest[part], value, hash: valueHash(value) };
        } else if (suggested) {
            latest[part] = {
                ...latest[part],
                ...(nextSuggestedValue !== null ? { value: nextSuggestedValue, suggested: true } : {}),
            };
        }
        return { wrote, suggested, skipped };
    }

    /** Takes out what cannot be written now, and says why. */
    function ready(part, build, skeleton) {
        const waits = dependenciesOf('kamige')[part].some(dep => blocked.has(dep) && wordless(dep, build))
            || (part === 'puzzles' && missingParts(build).length > 0);
        if (blocked.has(part)) return false;
        if (waits) {
            blocked.add(part);
            report.waiting.push(part);
            progress.parts[part] = 'waiting-on-failed';
        } else if (!writable(build, part, finish)) {
            if (build.polish?.parts?.[part] && !build.parts[part].locked) return false;
            report.skipped.push({ part, reason: build.parts[part].locked ? 'locked' : 'edited' });
            progress.parts[part] = 'skipped';
        } else if (part !== 'premise' && !skeleton) {
            failed(part, { reason: 'needs_premise' });
        } else if (layoutGaps(build).includes(part)) {
            failed(part, { reason: 'laid_out_by_hand', detail: byHandMessage([part]) });
        } else if (part === 'testimonies' && build.parts.testimonies.status === 'empty') {
            failed(part, { reason: 'needs_hearing', detail: NEEDS_HEARING_MESSAGE });
        } else {
            return true;
        }
        return false;
    }

    const enqueue = serializeQueue();
    let unlaid = false;
    for (const [n, stage] of stages.entries()) {
        stopIfAbandoned();
        if (!unlaid && stage.some(part => LAID_OUT.includes(part)) && needsLayout(read(), gm, invited)) unlaid = !await layOutChapters();
        const start = read();
        const skeleton = buildSkeleton(start);
        const parted = stage.filter(part => ready(part, start, skeleton));
        for (const part of parted) latest[part] = { value: start.parts[part].value, hash: valueHash(start.parts[part].value) };
        const groups = groupsOf(parted, start, true);
        const left = Object.fromEntries(parted.map(part => [part, groups.flat().filter(step => step.part === part).length]));
        for (const part of parted) if (!left[part]) progress.parts[part] = 'done';
        const laidOut = !needsLayout(start, gm, invited);
        const laterStages = stages.slice(n + 1).map(next => next.filter(part => !blocked.has(part) && writable(start, part, finish)));
        const later = laterStages.flatMap(next => groupsOf(next, start, laidOut)).flat().length;
        const polishFresh = [...new Set([...parted, ...laterStages.flat(), ...written].filter(part => !blocked.has(part)))];
        const polishPending = pendingPolishOf(start, parts, new Set(polishFresh));
        const polish = polishGroups(polishFresh, start, part => polishStepsOf(part, start, laidOut), new Set(start.polish?.done ?? [])).flat().length
            + polishPending.groups.flat().length;
        progress.total = progress.done + groups.flat().length + later + polish;

        for (const group of groups) {
            stopIfAbandoned();
            const build = read();
            const tasks = group.map(({ part, step }) => ({
                key: `${part}:${labelOf(step)}`,
                stepNamespace: `bk-build:${id}:${job.id}:${part}:${labelOf(step)}`,
                run: async stepCtx => {
                    progress.parts[part] = 'running';
                    progress.running = [...progress.running, part];
                    const scenes = Array.isArray(step) ? { scenes: step } : {};
                    try {
                        // The step reads the part as this run knows it, whatever the player types meanwhile.
                        const seen = { ...build, parts: { ...build.parts, [part]: { ...build.parts[part], value: latest[part].value } } };
                        const snapshot = {
                            basis: basisFor(seen, part),
                            sceneBasis: part === 'script' && Array.isArray(step)
                                ? Object.fromEntries(step.map(sceneId => [sceneId, sceneBasisFor(seen, sceneId)]))
                                : null,
                        };
                        const out = await runStep(`build-${part}`, part, kamigeModule(part, step), (data, limits) => partCtx(seen, skeleton, data, limits), stepCtx.signal, { label: labelOf(step) });
                        await enqueue(async () => {
                            if (job.abandoned || job.signal?.aborted) return;
                            const model = out.result;
                            let saved = { wrote: false, suggested: false, skipped: null };
                            if (model.source === 'fallback' || !model.value) {
                                failed(part, { ...failureOf(model, { narratorReason: out.resolved.reason, narratorDetail: out.resolved.detail, think: out.think }), ...scenes });
                            } else {
                                const { value, coverage, questions, characterChecks } = model.value;
                                const share = finish ? onlyMissing(part, latest[part].value, value) : value;
                                // What a step asks about a story it has read can give the story away.
                                if (!sealed) {
                                    raised.questions.push(...questions);
                                    raised.characterChecks.push(...characterChecks);
                                }
                                if (model.route?.usedFallback) report.notes.push(`fallback:${part}`);
                                try {
                                    saved = await save({ part, share, coverage, questions, characterChecks, by: { kind: 'model', label: String(model.route?.label ?? '').slice(0, 120) }, snapshot });
                                } catch (error) {
                                    if (error?.status === 404) throw error;
                                    failed(part, { reason: 'checks_failed', ...scenes, detail: String(error?.message ?? '').slice(0, 300) });
                                }
                                if (part === 'script' && model.missing?.length) {
                                    failed(part, { ...failureOf(model, { narratorReason: out.resolved.reason, narratorDetail: out.resolved.detail, think: out.think }), scenes: model.missing });
                                }
                            }
                            progress.done += 1;
                            left[part] -= 1;
                            if (saved.wrote) written.add(part);
                            if (saved.suggested && !report.suggested.includes(part)) report.suggested.push(part);
                            if (saved.skipped && !report.skipped.some(entry => entry.part === part)) report.skipped.push({ part, reason: saved.skipped });
                            const outcome = saved.wrote ? 'written' : saved.suggested ? 'suggested' : saved.skipped ?? 'failed';
                            if (progress.parts[part] !== 'failed' && !left[part]) progress.parts[part] = outcome === 'written' ? 'done' : outcome;
                            touch();
                        });
                        return { ...out, snapshot, persisted: true };
                    } finally {
                        const at = progress.running.indexOf(part);
                        progress.running = progress.running.filter((_, index) => index !== at);
                    }
                },
            }));
            const batch = await runParallelSteps({ concurrency, signal: job.signal }, tasks, { scope: 'worldgen' });
            stopIfAbandoned();
            for (const [index, item] of batch.results.entries()) {
                if (item.ok && item.value?.persisted) continue;
                const { part, step } = group[index];
                const scenes = Array.isArray(step) ? { scenes: step } : {};
                progress.done += 1;
                left[part] -= 1;
                failed(part, { reason: item.timedOut ? 'timeout' : 'model_error', ...scenes, ...(item.error?.message ? { detail: String(item.error.message).slice(0, 300) } : {}) });
                touch();
            }
        }
    }
    report.written.push(...parts.filter(part => written.has(part)));
    await polishKamige(run, Object.fromEntries([...written].filter(part => !blocked.has(part)).map(part => [part, latest[part].hash])), parts);
}

/**
 * 'Polish the script after writing': both editors go once over what this run
 * wrote. Their wording lands as one suggestion per part, checkpointed after
 * each step so a stop or restart keeps finished edits and Carry on resumes.
 */
async function polishKamige(run, wrote, askedParts = null) {
    const { root, id, job, read, report, progress, runStep, partCtx, checkpoint, failureOf, stopIfAbandoned, touch, now, concurrency } = run;
    const build = read();
    if (!kamigeSettings(build).polish) {
        if (build.polish) {
            const cleared = await checkpoint(root, id, current => (current.polish ? { ...current, polish: null } : null), now());
            if (cleared) report.revision = cleared.revision;
        }
        return;
    }
    const existing = pendingPolishOf(build, askedParts);
    const pendingParts = { ...existing.parts };
    const done = new Set(existing.done);
    const freshParts = [];
    for (const part of Object.keys(POLISH_PASSES)) {
        if (!wrote[part]) continue;
        const record = build.parts[part];
        if (!record || record.locked || record.status === 'empty' || valueHash(record.value) !== wrote[part]) continue;
        freshParts.push(part);
        for (const key of [...done]) if (key.startsWith(`${part}:`)) done.delete(key);
        pendingParts[part] = {
            hash: wrote[part],
            basis: basisFor(build, part),
            proposalId: `polish-${part}-${job.id}`.toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 40),
            ...(part === 'script' ? { sceneBasis: Object.fromEntries(Object.keys(record.value.scenes).map(sceneId => [sceneId, sceneBasisFor(build, sceneId)])) } : {}),
        };
    }
    const parts = Object.keys(POLISH_PASSES).filter(part => pendingParts[part] && !(part === 'script' && kamigeSteps('script', build, false).length > 0));
    if (!parts.length) return;
    const groups = polishGroups(parts, build, part => kamigeSteps(part, build, true), done);
    if (!groups.length) {
        const retired = await checkpoint(root, id, current => {
            if (!current.polish) return null;
            return { ...current, polish: mergePolish(current.polish, { retire: parts }) };
        }, now());
        if (retired) report.revision = retired.revision;
        return;
    }
    // Persist the polish queue for this run's parts without touching other parts already queued.
    const toUpsert = Object.fromEntries(parts.map(part => [part, pendingParts[part]]));
    const queued = await checkpoint(root, id, current => ({
        ...current,
        polish: mergePolish(current.polish, { upsert: toUpsert, clearDoneFor: freshParts }),
    }), now());
    if (queued) report.revision = queued.revision;

    const skeleton = buildSkeleton(build);
    const after = Object.fromEntries(parts.map(part => {
        const prior = build.proposals.find(item => item.id === pendingParts[part].proposalId);
        return [part, prior ? prior.after : build.parts[part].value];
    }));
    const expectedKeys = Object.fromEntries(parts.map(part => [part, expectedPolishKeys(part, build)]));
    const enqueue = serializeQueue();
    report.polished = [];
    progress.total = progress.done + groups.flat().length;
    const failPolish = (part, { scenes, detail, ...failure }) => {
        const info = { ...failure, ...(!build.sealed && { ...(scenes && { scenes }), ...(detail !== undefined && { detail }) }) };
        if (!report.notes.includes(`polish_failed:${part}`)) report.notes.push(`polish_failed:${part}`);
        const existing = report.failed.find(item => item.part === part && item.phase === 'polish');
        if (!existing) {
            report.failed.push({ part, phase: 'polish', ...info });
        } else if (info?.scenes?.length) {
            existing.scenes = [...new Set([...(existing.scenes ?? []), ...info.scenes])];
        }
    };

    for (const group of groups) {
        stopIfAbandoned();
        const { part, pass } = group[0];
        const seen = { ...build, parts: { ...build.parts, [part]: { ...build.parts[part], value: after[part] } } };
        const batch = await runParallelSteps({ concurrency, signal: job.signal }, group.map(({ step }) => {
            const label = `polish-${part}-${labelOf(step)}`;
            return {
                key: `${pass}:${label}`,
                stepNamespace: `bk-build:${id}:${job.id}:${label}:${pass}`,
                run: async stepCtx => {
                    progress.running = [...progress.running, part];
                    try {
                        const out = await runStep(pass, part, kamigePolishModule(pass, part, step), (data, limits) => ({
                            ...partCtx(seen, skeleton, data, limits), part, again: true, instruction: '', chip: null,
                        }), stepCtx.signal, { withLore: false, label });
                        await enqueue(async () => {
                            if (job.abandoned || job.signal?.aborted) return;
                            progress.done += 1;
                            const model = out.result;
                            if (model?.value && model.source !== 'fallback') {
                                const missing = Array.isArray(model.missing) ? model.missing : [];
                                if (missing.length) {
                                    failPolish(part, { ...failureOf(model, { narratorReason: out.resolved.reason, narratorDetail: out.resolved.detail, think: out.think }), scenes: missing });
                                }
                                const stepDelta = part === 'script' ? diffScriptDelta(seen.parts[part].value, model.value.value) : null;
                                const nextAfter = mergeKamigeStep(part, after[part], part === 'script' ? stepDelta : model.value.value);
                                const by = { kind: 'model', label: String(model.route?.label ?? '').slice(0, 120) };
                                const stepKeys = completedPolishKeys(part, pass, step, model);
                                const entry = pendingParts[part];
                                let tooMany = false;
                                let retiredPart = false;
                                try {
                                    const saved = await checkpoint(root, id, current => {
                                        const existing = current.proposals.find(item => item.id === entry.proposalId) ?? null;
                                        const mergedScript = part === 'script' ? mergeScriptProposal(current.parts.script.value, existing, stepDelta) : null;
                                        const changed = part === 'script'
                                            ? deltaHasChanges(mergedScript.delta)
                                            : valueHash(nextAfter) !== entry.hash;
                                        const others = current.proposals.filter(item => item.id !== entry.proposalId);
                                        if (changed && others.length >= BUILD_COUNTS.proposals) {
                                            tooMany = true;
                                            return null;
                                        }
                                        const nextDone = new Set([...(current.polish?.done ?? []), ...stepKeys]);
                                        retiredPart = !missing.length && expectedKeys[part].every(stepId => nextDone.has(stepId));
                                        const nextPolish = mergePolish(current.polish, retiredPart
                                            ? { retire: [part] }
                                            : { upsert: { [part]: entry }, addDone: stepKeys });
                                        const base = { ...current, polish: nextPolish };
                                        if (!changed) return base;
                                        const upstreamChanged = basisFor(current, part) !== entry.basis
                                            || Boolean(entry.sceneBasis && Object.entries(entry.sceneBasis).some(([sceneId, sceneHash]) => sceneBasisFor(current, sceneId) !== sceneHash));
                                        const proposalSceneBasis = part === 'script' && entry.sceneBasis
                                            ? Object.fromEntries((mergedScript.only?.scenes ?? Object.keys(entry.sceneBasis))
                                                .filter(sceneId => entry.sceneBasis[sceneId])
                                                .map(sceneId => [sceneId, entry.sceneBasis[sceneId]]))
                                            : null;
                                        return makeProposal({ ...base, proposals: others }, {
                                            id: entry.proposalId, part,
                                            after: part === 'script' ? mergedScript.after : nextAfter,
                                            ...(part === 'script' ? { only: mergedScript.only } : {}),
                                            basis: entry.basis,
                                            ...(proposalSceneBasis && Object.keys(proposalSceneBasis).length ? { sceneBasis: proposalSceneBasis } : {}),
                                            coverage: POLISH_PASSES[part].length > 1 ? POLISHED_LINES : POLISHED,
                                            questions: [], by, at: now(), jobId: job.id, late: true,
                                            before: lateBefore(entry.hash, valueHash(current.parts[part].value), {
                                                moved: upstreamChanged || existing?.before === STALE_BEFORE,
                                                touched: current.parts[part].locked || Boolean(existing?.stale),
                                            }),
                                        });
                                    }, now());
                                    if (saved) {
                                        after[part] = nextAfter;
                                        for (const stepKey of stepKeys) done.add(stepKey);
                                        if (retiredPart) delete pendingParts[part];
                                        report.revision = saved.revision;
                                        if (saved.proposals.some(item => item.id === entry.proposalId) && !report.polished.includes(part)) report.polished.push(part);
                                    } else {
                                        if (tooMany && !report.notes.includes('too_many_suggestions')) report.notes.push('too_many_suggestions');
                                        failPolish(part, tooMany ? { reason: 'too_many_suggestions', detail: '' } : { reason: 'checks_failed', detail: '' });
                                    }
                                } catch (error) {
                                    if (error?.status === 404) throw error;
                                    failPolish(part, { reason: 'checks_failed', detail: String(error?.message ?? '').slice(0, 300) });
                                }
                            } else {
                                failPolish(part, failureOf(model, { narratorReason: out.resolved.reason, narratorDetail: out.resolved.detail, think: out.think }));
                            }
                            touch();
                        });
                        return { ...out, persisted: true };
                    } finally {
                        const at = progress.running.indexOf(part);
                        progress.running = progress.running.filter((_, index) => index !== at);
                    }
                },
            };
        }), { scope: 'worldgen' });
        stopIfAbandoned();
        for (const item of batch.results) {
            if (item.ok && item.value?.persisted) continue;
            progress.done += 1;
            if (!job.abandoned && !job.signal?.aborted) {
                failPolish(part, { reason: 'model_error', detail: String(item.error?.message ?? '').slice(0, 300) });
            }
            touch();
        }
    }
    progress.running = [];
}

/** Step-level keys for a revision, matching polish keys so partial script replies retire only valid scenes. */
function revisionKeysFor(part, step, missing = []) {
    if (part === 'script' && Array.isArray(step)) {
        const dropped = new Set(missing ?? []);
        return step.filter(sceneId => !dropped.has(sceneId)).map(sceneId => `script:${sceneId}`);
    }
    return [`${part}:${labelOf(step)}`];
}

function sameRevisionRun(saved, part, instruction, chip, build) {
    if (!saved || saved.part !== part) return false;
    if ((saved.instruction ?? '') !== (instruction ?? '')) return false;
    if ((saved.chip ?? null) !== (chip ?? null)) return false;
    return saved.before === valueHash(build.parts[part].value);
}

/** Remaining steps of a revision, skipping any already finished in a matching checkpoint. */
function revisionSteps(build, part, { instruction = '', chip = null } = {}) {
    if (wordless(part, build)) return [];
    const saved = sameRevisionRun(build.revisionRun, part, instruction, chip, build) ? build.revisionRun : null;
    const done = new Set(saved?.done ?? []);
    const steps = kamigeSteps(part, build, true).flatMap(step => {
        if (part === 'script' && Array.isArray(step)) {
            const left = step.filter(sceneId => !done.has(`script:${sceneId}`));
            return left.length ? [left] : [];
        }
        return done.has(`${part}:${labelOf(step)}`) ? [] : [step];
    });
    return Array.from({ length: Math.ceil(steps.length / SIDE_BY_SIDE) }, (_, at) => steps.slice(at * SIDE_BY_SIDE, (at + 1) * SIDE_BY_SIDE));
}

export const planKamigeRevision = (build, part, options = {}) => revisionSteps(build, part, options).map(group => group.map(() => 'build-revise'));

function mergeQuestions(existing, added) {
    const out = [...(existing ?? [])];
    const seen = new Set(out.map(item => item.plain));
    for (const item of added ?? []) {
        if (!item?.plain || seen.has(item.plain)) continue;
        seen.add(item.plain);
        out.push(item);
    }
    return out;
}

/**
 * 'Ask for a change', 'Write again' and 'Update this part' for a kamige. Every
 * step's words, character checks and progress checkpoint immediately so a stop
 * or restart resumes without repeating finished steps or duplicating suggestions.
 */
export async function reviseKamige(run) {
    const { root, id, job, build, part, store, report, progress, raised, runStep, partCtx, checkpoint, withInterview, revalidateChecks, failureOf, stopIfAbandoned, touch, now, concurrency } = run;
    const instruction = job.instruction ?? '';
    const chip = job.chip ?? null;
    const resuming = sameRevisionRun(build.revisionRun, part, instruction, chip, build) ? build.revisionRun : null;
    const allSteps = kamigeSteps(part, build, true);
    const allKeys = allSteps.flatMap(step => revisionKeysFor(part, step));
    const groups = revisionSteps(build, part, { instruction, chip });
    const skeleton = buildSkeleton(build);
    const { value } = build.parts[part];
    const before = resuming?.before ?? valueHash(value);
    const beforeBasis = resuming?.basis ?? basisFor(build, part);
    const beforeSceneBasis = resuming?.sceneBasis ?? (part === 'script'
        ? Object.fromEntries(allSteps.filter(Array.isArray).flat().map(sceneId => [sceneId, sceneBasisFor(build, sceneId)]))
        : null);
    const proposalId = resuming?.proposalId ?? `${part}-${job.id}`.toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 40);
    const existingProposal = build.proposals.find(item => item.id === proposalId) ?? null;
    const coverage = [...(resuming?.coverage ?? [])];
    const doneKeys = new Set(resuming?.done ?? []);
    let savedQuestions = [...(resuming?.questions ?? [])];
    let after = existingProposal ? existingProposal.after : value;
    let onlyDelta = part === 'script' ? existingScriptDelta(existingProposal) : null;
    let by = existingProposal?.by ?? { kind: 'model', label: '' };
    let outcome = existingProposal ? 'suggested' : 'failed';
    let lastProposal = existingProposal;
    let lockedMidRun = false;
    let wasStale = Boolean(existingProposal?.before === STALE_BEFORE || existingProposal?.stale);
    const enqueue = serializeQueue();
    progress.total = groups.flat().length;
    const buildRunRecord = () => ({
        part,
        instruction,
        chip,
        proposalId,
        before,
        basis: beforeBasis,
        ...(beforeSceneBasis && Object.keys(beforeSceneBasis).length ? { sceneBasis: beforeSceneBasis } : {}),
        done: [...doneKeys],
        coverage: [...new Set(coverage)],
        ...(savedQuestions.length ? { questions: savedQuestions } : {}),
    });
    for (const group of groups) {
        stopIfAbandoned();
        if (store.requireBuild(root, id).build.parts[part].locked) {
            lockedMidRun = true;
            break;
        }
        const tasks = group.map(step => ({
            key: `${part}:${labelOf(step)}`,
            stepNamespace: `bk-build:${id}:${job.id}:${part}:${labelOf(step)}`,
            run: async stepCtx => {
                progress.running = [...progress.running, part];
                const scenes = Array.isArray(step) ? { scenes: step } : {};
                try {
                    const out = await runStep('build-revise', part, kamigeReviseModule(part, step), (data, limits) => ({
                        ...partCtx(build, skeleton, data, limits), part, again: true, instruction, chip,
                    }), stepCtx.signal, { label: labelOf(step) });
                    await enqueue(async () => {
                        if (job.abandoned || job.signal?.aborted) return;
                        const model = out.result;
                        progress.done += 1;
                        if (model.source === 'fallback' || !model.value) {
                            report.failed.push({ part, ...failureOf(model, { narratorReason: out.resolved.reason, narratorDetail: out.resolved.detail, think: out.think }), ...scenes });
                        } else {
                            const partialMissing = part === 'script' ? (model.missing ?? []) : [];
                            const finishedKeys = revisionKeysFor(part, step, partialMissing);
                            const was = valueHash(after);
                            const stepDelta = part === 'script' ? diffScriptDelta(value, model.value.value) : null;
                            after = mergeKamigeStep(part, after, part === 'script' ? stepDelta : model.value.value);
                            if (part === 'script') {
                                onlyDelta = {
                                    scenes: { ...(onlyDelta?.scenes ?? {}), ...stepDelta.scenes },
                                    earlyEndings: { ...(onlyDelta?.earlyEndings ?? {}), ...stepDelta.earlyEndings },
                                    hearts: { ...(onlyDelta?.hearts ?? {}), ...stepDelta.hearts },
                                };
                            }
                            if (valueHash(after) !== was) coverage.push(model.value.coverage);
                            savedQuestions = mergeQuestions(savedQuestions, model.value.questions);
                            by = { kind: 'model', label: String(model.route?.label ?? '').slice(0, 120) };
                            if (model.route?.usedFallback && !report.notes.includes(`fallback:${part}`)) report.notes.push(`fallback:${part}`);
                            const hasDiff = valueHash(after) !== before;
                            const checks = model.value.characterChecks ?? [];
                            const liveChecks = !build.sealed && checks.length && revalidateChecks
                                ? await revalidateChecks(store.requireBuild(root, id).build, checks)
                                : { checks, reconcile: null };
                            try {
                                const saved = await checkpoint(root, id, current => {
                                    const synced = liveChecks.reconcile ? liveChecks.reconcile(current) : current;
                                    let next = liveChecks.checks.length && withInterview
                                        ? withInterview(synced, { step: 'revise', questions: [], characterChecks: liveChecks.checks }).build
                                        : synced;
                                    if (next.parts[part].locked) lockedMidRun = true;
                                    let proposalStored = !hasDiff;
                                    if (hasDiff) {
                                        const others = next.proposals.filter(item => item.id !== proposalId);
                                        if (others.length >= BUILD_COUNTS.proposals) {
                                            outcome = 'too_many_suggestions';
                                        } else {
                                            outcome = 'suggested';
                                            proposalStored = true;
                                            const existing = next.proposals.find(item => item.id === proposalId);
                                            const upstreamChanged = basisFor(next, part) !== beforeBasis
                                                || Boolean(beforeSceneBasis && Object.entries(beforeSceneBasis).some(([sceneId, sceneHash]) => sceneBasisFor(next, sceneId) !== sceneHash));
                                            const partChanged = valueHash(next.parts[part].value) !== before;
                                            const stale = wasStale || lockedMidRun || existing?.before === STALE_BEFORE || Boolean(existing?.stale)
                                                || next.parts[part].locked || upstreamChanged || partChanged;
                                            if (stale) wasStale = true;
                                            let proposedAfter = after;
                                            let only;
                                            if (part === 'script') {
                                                const merged = mergeScriptProposal(next.parts[part].value, existing, onlyDelta);
                                                proposedAfter = merged.after;
                                                only = merged.only;
                                            }
                                            const proposalSceneBasis = part === 'script' && beforeSceneBasis
                                                ? Object.fromEntries((only?.scenes ?? Object.keys(beforeSceneBasis))
                                                    .filter(sceneId => beforeSceneBasis[sceneId])
                                                    .map(sceneId => [sceneId, beforeSceneBasis[sceneId]]))
                                                : null;
                                            next = makeProposal({ ...next, proposals: others }, {
                                                id: proposalId, part, after: proposedAfter,
                                                ...(only ? { only } : {}),
                                                basis: beforeBasis,
                                                ...(proposalSceneBasis && Object.keys(proposalSceneBasis).length ? { sceneBasis: proposalSceneBasis } : {}),
                                                coverage: [...new Set(coverage)].join(' ').slice(0, 600),
                                                questions: savedQuestions.map(question => question.plain).slice(0, 8),
                                                by, at: now(), jobId: job.id, late: true,
                                                before: lateBefore(before, valueHash(next.parts[part].value), {
                                                    moved: upstreamChanged || existing?.before === STALE_BEFORE,
                                                    touched: stale,
                                                }),
                                            });
                                        }
                                    }
                                    if (proposalStored) {
                                        for (const key of finishedKeys) doneKeys.add(key);
                                    }
                                    return { ...next, revisionRun: buildRunRecord() };
                                }, now());
                                if (saved) {
                                    report.revision = saved.revision;
                                    lastProposal = saved.proposals.find(item => item.id === proposalId) ?? lastProposal;
                                }
                            } catch (error) {
                                if (error?.status === 404) throw error;
                                outcome = 'failed';
                                report.failed.push({ part, reason: 'checks_failed', ...scenes, detail: String(error?.message ?? '').slice(0, 300) });
                            }
                            if (partialMissing.length) {
                                report.failed.push({ part, ...failureOf(model, { narratorReason: out.resolved.reason, narratorDetail: out.resolved.detail, think: out.think }), scenes: partialMissing });
                            }
                        }
                        touch();
                    });
                    return { ...out, persisted: true };
                } finally {
                    const at = progress.running.indexOf(part);
                    progress.running = progress.running.filter((_, index) => index !== at);
                }
            },
        }));
        const batch = await runParallelSteps({ concurrency, signal: job.signal }, tasks, { scope: 'worldgen' });
        stopIfAbandoned();
        for (const [index, item] of batch.results.entries()) {
            if (item.ok && item.value?.persisted) continue;
            const scenes = Array.isArray(group[index]) ? { scenes: group[index] } : {};
            progress.done += 1;
            report.failed.push({ part, reason: item.timedOut ? 'timeout' : 'model_error', ...scenes, ...(item.error?.message ? { detail: String(item.error.message).slice(0, 300) } : {}) });
            touch();
        }
        if (lockedMidRun) break;
    }
    progress.running = [];
    const allFinished = allKeys.every(key => doneKeys.has(key)) && !report.failed.length && outcome !== 'too_many_suggestions';
    if (allFinished || lockedMidRun) {
        await checkpoint(root, id, current => {
            if (current.revisionRun?.proposalId !== proposalId) return null;
            const next = { ...current };
            delete next.revisionRun;
            return next;
        }, now());
    }
    if (allFinished && savedQuestions.length) {
        raised.questions.push(...savedQuestions);
    }
    if (outcome === 'suggested') {
        report.proposal = { id: proposalId, part, coverage: lastProposal?.coverage ?? '', stale: lastProposal?.stale === true };
        report.suggested.push(part);
    } else if (lockedMidRun) {
        report.skipped.push({ part, reason: 'locked' });
        outcome = 'locked';
    } else if (outcome === 'too_many_suggestions') {
        report.skipped.push({ part, reason: outcome });
    } else if (!report.failed.length) {
        report.failed.push({ part, reason: 'unchanged', detail: NOTHING_CHANGED_MESSAGE });
    }
    progress.parts[part] = outcome === 'suggested' ? 'done' : outcome;
}

/** The model's half of 'Check the kamige'; without anything to judge there is no request at all. */
export function planKamigeReview(build) {
    const steps = checkQuestions(build);
    return Array.from({ length: Math.ceil(steps.length / SIDE_BY_SIDE) }, (_, at) => steps.slice(at * SIDE_BY_SIDE, (at + 1) * SIDE_BY_SIDE).map(() => 'build-review'));
}

/** 'Check the kamige': the game's own checks, then a model's yes or no. The build is not touched. */
export async function reviewKamige(run) {
    const { root, id, store, job, build, gm = null, invited = [], report, progress, runStep, failureOf, stopIfAbandoned, touch, prose, concurrency } = run;
    const steps = checkQuestions(build, { gm, invited });
    const found = exactFindings(build, { gm, invited });
    progress.total = steps.length;
    for (let from = 0; from < steps.length; from += SIDE_BY_SIDE) {
        stopIfAbandoned();
        const tasks = steps.slice(from, from + SIDE_BY_SIDE).map((questions, at) => {
            const label = `check-${from + at + 1}`;
            return {
                key: label,
                stepNamespace: `bk-build:${id}:${job.id}:${label}`,
                run: stepCtx => runStep('build-review', null, kamigeCheckModule, (data, limits) => ({ questions, prose, limits }), stepCtx.signal, { withLore: false, label }),
            };
        });
        const batch = await runParallelSteps({ concurrency, signal: job.signal }, tasks, { scope: 'worldgen' });
        stopIfAbandoned();
        for (const item of batch.results) {
            progress.done += 1;
            const model = item.ok ? item.value.result : null;
            if (!item.ok) {
                report.failed.push({ part: 'review', reason: item.timedOut ? 'timeout' : 'model_error', ...(item.error?.message ? { detail: String(item.error.message).slice(0, 300) } : {}) });
            } else if (model.source === 'fallback' || !model.value) {
                const { think, resolved } = item.value;
                report.failed.push({ part: 'review', ...failureOf(model, { narratorReason: resolved.reason, narratorDetail: resolved.detail, think }) });
            } else {
                found.push(...model.value.findings);
            }
            touch();
        }
    }
    const latest = store.requireBuild(root, id).build;
    report.reviewedRevision = build.revision;
    report.complete = !report.failed.length && !job.signal.aborted;
    report.stale = latest.revision !== build.revision;
    if (found.length || report.complete) {
        report.findings = found.map((finding, at) => ({ id: `finding-${at + 1}`, ...finding }));
    }
}
