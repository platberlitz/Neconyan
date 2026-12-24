// The 'write' action for a kamige (plan 2.5, 3.10): the world first, then the
// chapters, which code lays out, then the words of everything that hangs on
// them. Lines and scripts take several steps, each saved by itself, so a
// stopped or failed run keeps every finished one and a retry fills the gaps.
//
// A step is saved only while the part still holds what this run last saw or
// wrote. Otherwise its words wait in one suggestion beside the player's own.

import { runParallelSteps } from '../concurrency.js';
import { kamigeModule, kamigeSteps, mergeKamigeStep, SCRIPT_SCENES_PER_STEP, wordless } from '../modules/build-kamige.js';
import { KAMIGE_TABLES } from '../rules/tables/kamige-v1.js';
import { StoreError } from '../store/paths.js';
import { buildSkeleton, missingParts } from './compile.js';
import { draftFrame } from './kamige-draft.js';
import { kamigeFrame } from './kamige-frame.js';
import { kamigeSettings } from './kamige-parts.js';
import { BUILD_COUNTS, emptyPartValue, makeProposal, partIdsOf, setPart, valueHash } from './model.js';
import { basisFor, dependenciesOf, markStale, stepOrder, withSceneBasis } from './plan.js';

export const NEEDS_HEARING_MESSAGE = 'No scene has a hearing yet. Add a testimony on the Puzzles tab first.';

/** What the layout of the chapters fills with blanks. */
const LAID_OUT = Object.freeze(['scenes', 'endings', 'routes', 'talks', 'testimonies']);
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

/** The parts a run would write and its model steps, as groups of module ids. Pure. */
export function planKamigeWrite(build, asked = null) {
    const laidOut = !needsLayout(build);
    const parts = usedParts(build).filter(part => (!asked || asked.includes(part)) && writable(build, part));
    const groups = stagesOf(parts).flatMap(stage => groupsOf(stage, build, laidOut));
    return { parts: parts.filter(part => groups.some(group => group.some(step => step.part === part))), groups: groups.map(group => group.map(({ part }) => `build-${part}`)) };
}

const labelOf = step => (Array.isArray(step) ? step.join('-') : String(step ?? 'all'));

/**
 * Writes the parts. `run` hands over the job's own helpers from run.js.
 * @param {object} run
 */
export async function writeKamige({ root, id, job, parts, read, report, progress, raised, runStep, partCtx, checkpoint, failureOf, stopIfAbandoned, touch, now, concurrency }) {
    const blocked = new Set();
    const written = new Set();
    /** What this run last saw or wrote of a part, and the suggestion it has going for one. */
    const latest = {};
    const stages = stagesOf(parts);
    const failed = (part, failure) => {
        blocked.add(part);
        progress.parts[part] = 'failed';
        report.failed.push({ part, ...failure });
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

    async function save({ part, share, coverage, questions, by }) {
        let outcome = null;
        const at = now();
        const saved = await checkpoint(root, id, current => {
            const record = current.parts[part];
            const seen = latest[part];
            if (!record.locked && !seen.suggested && valueHash(record.value) === seen.hash) {
                outcome = 'written';
                const next = setPart(current, part, mergeKamigeStep(part, record.value, share), { by, at, basis: basisFor(current, part), status: 'drafted' });
                return markStale(withSceneBasis(next, current));
            }
            const proposalId = `${part}-${job.id}`.toLowerCase().slice(0, 40);
            const others = current.proposals.filter(item => item.id !== proposalId);
            if (others.length >= BUILD_COUNTS.proposals) {
                outcome = 'too_many_suggestions';
                return null;
            }
            outcome = 'suggested';
            seen.value = mergeKamigeStep(part, seen.value, share);
            return makeProposal({ ...current, proposals: others }, {
                id: proposalId, part, after: seen.value, coverage, by, at, jobId: job.id, late: true,
                // A locked part may still hold what the step read; its suggestion is late all the same.
                before: record.locked && valueHash(record.value) === seen.hash ? valueHash(null) : seen.hash,
                questions: questions.map(question => question.plain),
            });
        }, at);
        if (saved) report.revision = saved.revision;
        if (outcome === 'written') {
            const { value } = read().parts[part];
            latest[part] = { value, hash: valueHash(value) };
        } else if (outcome === 'suggested') latest[part].suggested = true;
        return outcome;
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

    for (const [n, stage] of stages.entries()) {
        stopIfAbandoned();
        if (stage.some(part => LAID_OUT.includes(part)) && needsLayout(read()) && !await layOutChapters()) continue;
        const start = read();
        const skeleton = buildSkeleton(start);
        const parted = stage.filter(part => ready(part, start, skeleton));
        for (const part of parted) latest[part] = { value: start.parts[part].value, hash: valueHash(start.parts[part].value) };
        const groups = groupsOf(parted, start, true);
        const left = Object.fromEntries(parted.map(part => [part, groups.flat().filter(step => step.part === part).length]));
        for (const part of parted) if (!left[part]) progress.parts[part] = 'done';
        const later = stages.slice(n + 1).flatMap(next => groupsOf(next.filter(part => !blocked.has(part)), start, !needsLayout(start))).flat().length;
        progress.total = progress.done + groups.flat().length + later;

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
                        return await runStep(`build-${part}`, part, kamigeModule(part, step), (data, limits) => partCtx(seen, skeleton, data, limits), stepCtx.signal, { label: labelOf(step) });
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
                let outcome = 'failed';
                if (!item.ok) {
                    failed(part, { reason: item.timedOut ? 'timeout' : 'model_error', ...scenes, ...(item.error?.message ? { detail: String(item.error.message).slice(0, 300) } : {}) });
                } else if (model.source === 'fallback' || !model.value) {
                    const { think, resolved } = item.value;
                    failed(part, { ...failureOf(model, { narratorReason: resolved.reason, narratorDetail: resolved.detail, think }), ...scenes });
                } else {
                    const { value: share, coverage, questions, characterChecks } = model.value;
                    raised.questions.push(...questions);
                    raised.characterChecks.push(...characterChecks);
                    if (model.route?.usedFallback) report.notes.push(`fallback:${part}`);
                    try {
                        outcome = await save({ part, share, coverage, questions, by: { kind: 'model', label: String(model.route?.label ?? '').slice(0, 120) } });
                    } catch (error) {
                        if (error?.status === 404) throw error;
                        failed(part, { reason: 'checks_failed', ...scenes, detail: String(error?.message ?? '').slice(0, 300) });
                    }
                }
                if (outcome === 'written') written.add(part);
                else if (outcome === 'suggested' && !report.suggested.includes(part)) report.suggested.push(part);
                else if (['locked', 'too_many_suggestions'].includes(outcome) && !report.skipped.some(entry => entry.part === part)) report.skipped.push({ part, reason: outcome });
                if (progress.parts[part] !== 'failed' && !left[part]) progress.parts[part] = outcome === 'written' ? 'done' : outcome;
                touch();
            }
        }
    }
    report.written.push(...parts.filter(part => written.has(part)));
}
