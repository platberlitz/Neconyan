// The 'write' action for a kamige (plan 2.5, 3.10): the world first, then the
// chapters, which code lays out, then the words of everything that hangs on
// them. Lines and scripts take several steps, each saved by itself, so a
// stopped or failed run keeps every finished one and a retry fills the gaps.
//
// A step is saved only while the part still holds what this run last saw or
// wrote. Otherwise its words wait in one suggestion beside the player's own.

import { runParallelSteps } from '../concurrency.js';
import { kamigeModule, kamigeSteps, mergeKamigeStep, SCRIPT_SCENES_PER_STEP, wordless } from '../modules/build-kamige.js';
import { checkQuestions, exactFindings, kamigeCheckModule } from '../modules/build-kamige-check.js';
import { kamigePolishModule, POLISH_PASSES } from '../modules/build-polish.js';
import { kamigeReviseModule } from '../modules/build-revise.js';
import { KAMIGE_TABLES } from '../rules/tables/kamige-v1.js';
import { StoreError } from '../store/paths.js';
import { buildSkeleton, missingParts } from './compile.js';
import { draftFrame } from './kamige-draft.js';
import { kamigeFrame } from './kamige-frame.js';
import { kamigeSettings } from './kamige-parts.js';
import { BUILD_COUNTS, emptyPartValue, makeProposal, partIdsOf, setPart, valueHash } from './model.js';
import { STALE_BEFORE, basisFor, dependenciesOf, markStale, sceneBasisFor, stepOrder, withSceneBasis } from './plan.js';

export const NEEDS_HEARING_MESSAGE = 'No scene has a hearing yet. Add a testimony on the Puzzles tab first.';

export const NOTHING_CHANGED_MESSAGE = 'The model changed nothing in this part. Say more plainly what should change, then ask again.';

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

/** Whether a run may write into a part: it holds no word yet, or only a model's with blanks left. */
function writable(build, part) {
    const record = build.parts[part];
    if (record.locked) return false;
    if (record.status === 'empty' || wordless(part, build)) return true;
    return MANY_STEPS.includes(part) && record.by?.kind === 'model' && kamigeSteps(part, build).length > 0;
}

const emptied = build => ({
    ...build,
    parts: {
        ...build.parts,
        ...Object.fromEntries(LAID_OUT.map(part => [part, { ...build.parts[part], value: emptyPartValue(part, build.kind), status: 'empty' }])),
    },
});

/** Whether code still has to lay out the chapters. A layout somebody changed by hand is kept. */
function needsLayout(build) {
    if (build.parts.scenes.status === 'empty') return true;
    if (!LAID_OUT.every(part => wordless(part, build) && !build.parts[part].locked)) return false;
    try {
        return valueHash(kamigeFrame(emptied(build)).parts.scenes) === valueHash(build.parts.scenes.value);
    } catch {
        return false;
    }
}

function layOut(current, at) {
    if (!LAID_OUT.every(part => wordless(part, current))) {
        throw new StoreError(409, 'frame_not_empty', 'The scenes, routes or endings already hold something. Empty them first, then lay out the chapters again.');
    }
    const { parts, brief } = draftFrame(emptied(current));
    let next = structuredClone(current);
    next.brief.kamige = { ...next.brief.kamige, ...brief };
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
    const perChapter = KAMIGE_TABLES.scenes[build.parts.premise.value.length] ?? KAMIGE_TABLES.scenes.standard;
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

/** The polish pass over what a run writes: per part and editor, groups of steps side by side. */
function polishGroups(parts, build, stepsFor) {
    if (!kamigeSettings(build).polish) return [];
    return Object.keys(POLISH_PASSES).filter(part => parts.includes(part)).flatMap(part => POLISH_PASSES[part].flatMap(pass => {
        const steps = stepsFor(part).map(step => ({ part, pass, step }));
        return Array.from({ length: Math.ceil(steps.length / SIDE_BY_SIDE) }, (_, at) => steps.slice(at * SIDE_BY_SIDE, (at + 1) * SIDE_BY_SIDE));
    }));
}

/** The parts a run would write and its model steps, as groups of module ids. Pure. */
export function planKamigeWrite(build, asked = null) {
    const laidOut = !needsLayout(build);
    const parts = usedParts(build).filter(part => (!asked || asked.includes(part)) && writable(build, part));
    const groups = stagesOf(parts).flatMap(stage => groupsOf(stage, build, laidOut));
    const written = parts.filter(part => groups.some(group => group.some(step => step.part === part)));
    return {
        parts: written,
        groups: [
            ...groups.map(group => group.map(({ part }) => `build-${part}`)),
            ...polishGroups(written, build, part => stepsOf(part, build, laidOut)).map(group => group.map(({ pass }) => pass)),
        ],
    };
}

const labelOf = step => (Array.isArray(step) ? step.join('-') : String(step ?? 'all'));

/**
 * Writes the parts. `run` hands over the job's own helpers from run.js.
 * @param {object} run
 */
export async function writeKamige(run) {
    const { root, id, job, parts, read, report, progress, raised, runStep, partCtx, checkpoint, failureOf, stopIfAbandoned, touch, now, concurrency } = run;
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
        try {
            const saved = await checkpoint(root, id, current => (needsLayout(current) ? layOut(current, now()) : null), now());
            if (saved) report.revision = saved.revision;
            return true;
        } catch (error) {
            if (error?.status === 404) throw error;
            const waiting = parts.filter(part => [...LAID_OUT, 'script', 'loops'].includes(part));
            waiting.forEach(part => blocked.add(part));
            const [first, ...rest] = waiting;
            failed(first, { reason: error?.code ?? 'checks_failed', detail: String(error?.message ?? '').slice(0, 300) });
            for (const part of rest) {
                report.waiting.push(part);
                progress.parts[part] = 'waiting-on-failed';
            }
            return false;
        }
    }

    async function save({ part, share, coverage, questions, by, snapshot = null }) {
        let wrote = false;
        let suggested = false;
        let skipped = null;
        let nextLateScenes = null;
        let nextSuggestedValue = null;
        const at = now();
        const saved = await checkpoint(root, id, current => {
            const record = current.parts[part];
            const seen = latest[part];
            const locked = record.locked;
            const edited = valueHash(record.value) !== seen.hash;
            const proposalId = `${part}-${job.id}`.toLowerCase().slice(0, 40);
            const others = current.proposals.filter(item => item.id !== proposalId);

            if (part === 'script' && snapshot?.sceneBasis && !locked && !edited && !seen.suggested) {
                const entries = Object.entries(share.scenes ?? {});
                const freshEntries = entries.filter(([sceneId]) => sceneBasisFor(current, sceneId) === snapshot.sceneBasis[sceneId]);
                const staleEntries = entries.filter(([sceneId]) => sceneBasisFor(current, sceneId) !== snapshot.sceneBasis[sceneId]);
                let next = current;
                if (freshEntries.length) {
                    const freshShare = { scenes: Object.fromEntries(freshEntries) };
                    const freshBases = Object.fromEntries(freshEntries.map(([sceneId]) => [sceneId, snapshot.sceneBasis[sceneId]]));
                    next = setPart(next, part, mergeKamigeStep(part, next.parts[part].value, freshShare), { by, at, basis: snapshot.basis, status: 'drafted' });
                    next = markStale(withSceneBasis(next, current, freshBases));
                    wrote = true;
                }
                if (staleEntries.length) {
                    const lateScenes = { ...(seen.lateScenes ?? {}), ...Object.fromEntries(staleEntries) };
                    const nextOthers = next.proposals.filter(item => item.id !== proposalId);
                    if (nextOthers.length >= BUILD_COUNTS.proposals) {
                        skipped = 'too_many_suggestions';
                        return wrote ? next : null;
                    }
                    suggested = true;
                    nextLateScenes = lateScenes;
                    return makeProposal({ ...next, proposals: nextOthers }, {
                        id: proposalId, part, after: { scenes: { ...next.parts[part].value.scenes, ...lateScenes } },
                        coverage, by, at, jobId: job.id, late: true, before: STALE_BEFORE,
                        questions: questions.map(question => question.plain),
                    });
                }
                if (wrote && seen.lateScenes && Object.keys(seen.lateScenes).length) {
                    const existing = next.proposals.find(item => item.id === proposalId);
                    if (existing) {
                        const nextOthers = next.proposals.filter(item => item.id !== proposalId);
                        return makeProposal({ ...next, proposals: nextOthers }, {
                            id: proposalId, part, after: { scenes: { ...next.parts[part].value.scenes, ...seen.lateScenes } },
                            coverage: existing.coverage, by: existing.by, at: existing.at, jobId: existing.jobId, late: true, before: STALE_BEFORE,
                            questions: existing.questions,
                        });
                    }
                }
                return wrote ? next : null;
            }

            const upstreamChanged = part === 'script' && snapshot?.sceneBasis
                ? Object.entries(snapshot.sceneBasis).some(([sceneId, hash]) => sceneBasisFor(current, sceneId) !== hash)
                : Boolean(snapshot?.basis && basisFor(current, part) !== snapshot.basis);
            if (!locked && !edited && !seen.suggested && !upstreamChanged) {
                wrote = true;
                const next = setPart(current, part, mergeKamigeStep(part, record.value, share), { by, at, basis: snapshot?.basis ?? basisFor(current, part), status: 'drafted' });
                return markStale(withSceneBasis(next, current, snapshot?.sceneBasis ?? null));
            }
            if (others.length >= BUILD_COUNTS.proposals) {
                skipped = 'too_many_suggestions';
                return null;
            }
            suggested = true;
            nextSuggestedValue = mergeKamigeStep(part, seen.value, share);
            const forceStale = locked || upstreamChanged || valueHash(record.value) === seen.hash;
            return makeProposal({ ...current, proposals: others }, {
                id: proposalId, part, after: nextSuggestedValue, coverage, by, at, jobId: job.id, late: true,
                // A locked part or changed dependency may leave this part's own value untouched; its suggestion is stale all the same.
                before: forceStale ? STALE_BEFORE : seen.hash,
                questions: questions.map(question => question.plain),
            });
        }, at);
        if (saved) report.revision = saved.revision;
        if (wrote) {
            const { value } = read().parts[part];
            latest[part] = { ...latest[part], value, hash: valueHash(value), ...(nextLateScenes ? { lateScenes: nextLateScenes } : {}) };
        } else if (suggested) {
            latest[part] = {
                ...latest[part],
                ...(nextSuggestedValue !== null ? { value: nextSuggestedValue, suggested: true } : {}),
                ...(nextLateScenes ? { lateScenes: nextLateScenes } : {}),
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
        } else if (!writable(build, part)) {
            report.skipped.push({ part, reason: build.parts[part].locked ? 'locked' : 'edited' });
            progress.parts[part] = 'skipped';
        } else if (part !== 'premise' && !skeleton) {
            failed(part, { reason: 'needs_premise' });
        } else if (part === 'testimonies' && build.parts.testimonies.status === 'empty') {
            failed(part, { reason: 'needs_hearing', detail: NEEDS_HEARING_MESSAGE });
        } else {
            return true;
        }
        return false;
    }

    let unlaid = false;
    for (const [n, stage] of stages.entries()) {
        stopIfAbandoned();
        if (!unlaid && stage.some(part => LAID_OUT.includes(part)) && needsLayout(read())) unlaid = !await layOutChapters();
        const start = read();
        const skeleton = buildSkeleton(start);
        const parted = stage.filter(part => ready(part, start, skeleton));
        for (const part of parted) latest[part] = { value: start.parts[part].value, hash: valueHash(start.parts[part].value) };
        const groups = groupsOf(parted, start, true);
        const left = Object.fromEntries(parted.map(part => [part, groups.flat().filter(step => step.part === part).length]));
        for (const part of parted) if (!left[part]) progress.parts[part] = 'done';
        const later = stages.slice(n + 1).flatMap(next => groupsOf(next.filter(part => !blocked.has(part)), start, !needsLayout(start))).flat().length;
        const polish = polishGroups(parts.filter(part => !blocked.has(part)), start, part => stepsOf(part, start, !needsLayout(start))).flat().length;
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
                        return { ...out, snapshot };
                    } finally {
                        const at = progress.running.indexOf(part);
                        progress.running = progress.running.filter((_, index) => index !== at);
                    }
                },
            }));
            const batch = await runParallelSteps({ concurrency, signal: job.signal }, tasks, { scope: 'worldgen' });
            stopIfAbandoned();
            for (const [index, item] of batch.results.entries()) {
                const { part, step } = group[index];
                const scenes = Array.isArray(step) ? { scenes: step } : {};
                progress.done += 1;
                left[part] -= 1;
                const model = item.ok ? item.value.result : null;
                let saved = { wrote: false, suggested: false, skipped: null };
                if (!item.ok) {
                    failed(part, { reason: item.timedOut ? 'timeout' : 'model_error', ...scenes, ...(item.error?.message ? { detail: String(item.error.message).slice(0, 300) } : {}) });
                } else if (model.source === 'fallback' || !model.value) {
                    const { think, resolved } = item.value;
                    failed(part, { ...failureOf(model, { narratorReason: resolved.reason, narratorDetail: resolved.detail, think }), ...scenes });
                } else {
                    const { value: share, coverage, questions, characterChecks } = model.value;
                    // What a step asks about a story it has read can give the story away.
                    if (!sealed) {
                        raised.questions.push(...questions);
                        raised.characterChecks.push(...characterChecks);
                    }
                    if (model.route?.usedFallback) report.notes.push(`fallback:${part}`);
                    try {
                        saved = await save({ part, share, coverage, questions, by: { kind: 'model', label: String(model.route?.label ?? '').slice(0, 120) }, snapshot: item.value.snapshot });
                    } catch (error) {
                        if (error?.status === 404) throw error;
                        failed(part, { reason: 'checks_failed', ...scenes, detail: String(error?.message ?? '').slice(0, 300) });
                    }
                }
                if (saved.wrote) written.add(part);
                if (saved.suggested && !report.suggested.includes(part)) report.suggested.push(part);
                if (saved.skipped && !report.skipped.some(entry => entry.part === part)) report.skipped.push({ part, reason: saved.skipped });
                const outcome = saved.wrote ? 'written' : saved.suggested ? 'suggested' : saved.skipped ?? 'failed';
                if (progress.parts[part] !== 'failed' && !left[part]) progress.parts[part] = outcome === 'written' ? 'done' : outcome;
                touch();
            }
        }
    }
    report.written.push(...parts.filter(part => written.has(part)));
    await polishKamige(run, Object.fromEntries([...written].map(part => [part, latest[part].hash])));
}

/**
 * 'Polish the script after writing': both editors go once over what this run
 * wrote. Their wording lands as one suggestion per part. A step that fails
 * leaves the draft as it is and never fails the run.
 */
async function polishKamige(run, wrote) {
    const { root, id, job, read, report, progress, runStep, partCtx, checkpoint, stopIfAbandoned, touch, now, concurrency } = run;
    const build = read();
    const parts = Object.keys(wrote).filter(part => !build.parts[part].locked && valueHash(build.parts[part].value) === wrote[part]);
    const groups = polishGroups(parts, build, part => kamigeSteps(part, build, true));
    const skeleton = buildSkeleton(build);
    const beforeBasis = Object.fromEntries(parts.map(part => [part, basisFor(build, part)]));
    const beforeSceneBasis = parts.includes('script')
        ? Object.fromEntries(Object.keys(build.parts.script.value.scenes).map(sceneId => [sceneId, sceneBasisFor(build, sceneId)]))
        : {};
    const after = Object.fromEntries(parts.map(part => [part, build.parts[part].value]));
    const by = {};
    progress.total = progress.done + groups.flat().length;
    for (const group of groups) {
        stopIfAbandoned();
        const { part, pass } = group[0];
        const seen = { ...build, parts: { ...build.parts, [part]: { ...build.parts[part], value: after[part] } } };
        progress.running = [part];
        const batch = await runParallelSteps({ concurrency, signal: job.signal }, group.map(({ step }) => {
            const label = `polish-${part}-${labelOf(step)}`;
            return {
                key: `${pass}:${label}`,
                stepNamespace: `bk-build:${id}:${job.id}:${label}:${pass}`,
                run: stepCtx => runStep(pass, part, kamigePolishModule(pass, part, step), (data, limits) => ({
                    ...partCtx(seen, skeleton, data, limits), part, again: true, instruction: '', chip: null,
                }), stepCtx.signal, { withLore: false, label }),
            };
        }), { scope: 'worldgen' });
        stopIfAbandoned();
        for (const item of batch.results) {
            progress.done += 1;
            const model = item.ok ? item.value.result : null;
            if (model?.value && model.source !== 'fallback') {
                after[part] = mergeKamigeStep(part, after[part], model.value.value);
                by[part] = { kind: 'model', label: String(model.route?.label ?? '').slice(0, 120) };
            } else if (!report.notes.includes(`polish_failed:${part}`)) {
                report.notes.push(`polish_failed:${part}`);
            }
            touch();
        }
    }
    progress.running = [];
    report.polished = [];
    for (const part of parts.filter(name => by[name] && valueHash(after[name]) !== wrote[name])) {
        const proposalId = `polish-${part}-${job.id}`.toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 40);
        const editors = POLISH_PASSES[part].length > 1 ? 'The Proofreader and the Dialogue Humaniser' : 'The Proofreader';
        try {
            const saved = await checkpoint(root, id, current => {
                const others = current.proposals.filter(item => item.id !== proposalId);
                if (others.length >= BUILD_COUNTS.proposals) return null;
                const upstreamChanged = basisFor(current, part) !== beforeBasis[part]
                    || (part === 'script' && Object.entries(beforeSceneBasis).some(([sceneId, hash]) => sceneBasisFor(current, sceneId) !== hash));
                return makeProposal({ ...current, proposals: others }, {
                    id: proposalId, part, after: after[part], coverage: `${editors} went over the wording. Ids, points and outcomes are untouched.`, questions: [],
                    by: by[part], at: now(), jobId: job.id, late: true, before: current.parts[part].locked || upstreamChanged ? STALE_BEFORE : wrote[part],
                });
            }, now());
            if (saved) {
                report.revision = saved.revision;
                report.polished.push(part);
            } else {
                report.notes.push(`polish_failed:${part}`);
            }
        } catch (error) {
            if (error?.status === 404) throw error;
            report.notes.push(`polish_failed:${part}`);
        }
        touch();
    }
}

/** The steps of a revision, as many side by side as a draft runs. None when the part holds no word yet. */
function revisionSteps(build, part) {
    if (wordless(part, build)) return [];
    const steps = kamigeSteps(part, build, true);
    return Array.from({ length: Math.ceil(steps.length / SIDE_BY_SIDE) }, (_, at) => steps.slice(at * SIDE_BY_SIDE, (at + 1) * SIDE_BY_SIDE));
}

export const planKamigeRevision = (build, part) => revisionSteps(build, part).map(group => group.map(() => 'build-revise'));

/**
 * 'Ask for a change', 'Write again' and 'Update this part' for a kamige. Every
 * step's words land in one suggestion; the part itself is never written.
 */
export async function reviseKamige(run) {
    const { root, id, job, build, part, report, progress, raised, runStep, partCtx, checkpoint, failureOf, stopIfAbandoned, touch, now, concurrency } = run;
    const groups = revisionSteps(build, part);
    const skeleton = buildSkeleton(build);
    const { value } = build.parts[part];
    const before = valueHash(value);
    const beforeBasis = basisFor(build, part);
    const beforeSceneBasis = part === 'script'
        ? Object.fromEntries(groups.flat().flat().map(sceneId => [sceneId, sceneBasisFor(build, sceneId)]))
        : null;
    const coverage = [];
    let after = value;
    let by = { kind: 'model', label: '' };
    progress.total = groups.flat().length;
    for (const group of groups) {
        stopIfAbandoned();
        const tasks = group.map(step => ({
            key: `${part}:${labelOf(step)}`,
            stepNamespace: `bk-build:${id}:${job.id}:${part}:${labelOf(step)}`,
            run: stepCtx => runStep('build-revise', part, kamigeReviseModule(part, step), (data, limits) => ({
                ...partCtx(build, skeleton, data, limits), part, again: true, instruction: job.instruction ?? '', chip: job.chip ?? null,
            }), stepCtx.signal, { label: labelOf(step) }),
        }));
        const batch = await runParallelSteps({ concurrency, signal: job.signal }, tasks, { scope: 'worldgen' });
        stopIfAbandoned();
        for (const [index, item] of batch.results.entries()) {
            const scenes = Array.isArray(group[index]) ? { scenes: group[index] } : {};
            const model = item.ok ? item.value.result : null;
            progress.done += 1;
            if (!item.ok) {
                report.failed.push({ part, reason: item.timedOut ? 'timeout' : 'model_error', ...scenes, ...(item.error?.message ? { detail: String(item.error.message).slice(0, 300) } : {}) });
            } else if (model.source === 'fallback' || !model.value) {
                const { think, resolved } = item.value;
                report.failed.push({ part, ...failureOf(model, { narratorReason: resolved.reason, narratorDetail: resolved.detail, think }), ...scenes });
            } else {
                const was = valueHash(after);
                after = mergeKamigeStep(part, after, model.value.value);
                if (valueHash(after) !== was) coverage.push(model.value.coverage);
                raised.questions.push(...model.value.questions);
                raised.characterChecks.push(...model.value.characterChecks);
                by = { kind: 'model', label: String(model.route?.label ?? '').slice(0, 120) };
                if (model.route?.usedFallback && !report.notes.includes(`fallback:${part}`)) report.notes.push(`fallback:${part}`);
            }
            touch();
        }
    }
    progress.running = [];
    let outcome = 'failed';
    if (valueHash(after) !== before) {
        const proposalId = `${part}-${job.id}`.toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 40);
        try {
            const saved = await checkpoint(root, id, current => {
                const others = current.proposals.filter(item => item.id !== proposalId);
                if (others.length >= BUILD_COUNTS.proposals) {
                    outcome = 'too_many_suggestions';
                    return null;
                }
                outcome = 'suggested';
                const upstreamChanged = basisFor(current, part) !== beforeBasis
                    || Boolean(beforeSceneBasis && Object.entries(beforeSceneBasis).some(([sceneId, hash]) => sceneBasisFor(current, sceneId) !== hash));
                return makeProposal({ ...current, proposals: others }, {
                    id: proposalId, part, after, coverage: [...new Set(coverage)].join(' ').slice(0, 600), questions: raised.questions.map(question => question.plain).slice(0, 8),
                    by, at: now(), jobId: job.id, late: true, before: current.parts[part].locked || upstreamChanged ? STALE_BEFORE : before,
                });
            }, now());
            if (saved) {
                report.revision = saved.revision;
                const proposal = saved.proposals.find(item => item.id === proposalId);
                report.proposal = { id: proposalId, part, coverage: proposal?.coverage ?? '', stale: proposal?.stale === true };
            }
        } catch (error) {
            if (error?.status === 404) throw error;
            outcome = 'failed';
            report.failed.push({ part, reason: 'checks_failed', detail: String(error?.message ?? '').slice(0, 300) });
        }
    } else if (!report.failed.length) {
        report.failed.push({ part, reason: 'checks_failed', detail: NOTHING_CHANGED_MESSAGE });
    }
    progress.parts[part] = outcome === 'suggested' ? 'done' : outcome;
    if (outcome === 'suggested') report.suggested.push(part);
    else if (outcome === 'too_many_suggestions') report.skipped.push({ part, reason: outcome });
}

/** The model's half of 'Check the kamige'; without anything to judge there is no request at all. */
export function planKamigeReview(build) {
    const steps = checkQuestions(build);
    return Array.from({ length: Math.ceil(steps.length / SIDE_BY_SIDE) }, (_, at) => steps.slice(at * SIDE_BY_SIDE, (at + 1) * SIDE_BY_SIDE).map(() => 'build-review'));
}

/** 'Check the kamige': the game's own checks, then a model's yes or no. The build is not touched. */
export async function reviewKamige(run) {
    const { id, job, build, report, progress, runStep, failureOf, stopIfAbandoned, touch, prose, concurrency } = run;
    const steps = checkQuestions(build);
    const found = exactFindings(build);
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
    report.findings = found.map((finding, at) => ({ id: `finding-${at + 1}`, ...finding }));
    report.reviewedRevision = build.revision;
}
