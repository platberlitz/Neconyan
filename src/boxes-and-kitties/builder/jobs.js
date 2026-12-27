// Campaign build jobs on the story runner (plan 3.7): one live job per build,
// a repeated request for the same parts joins it, a request for other parts
// is refused while it runs, Stop keeps what was written, and Retry carries on
// from the build on disk. The play service hands in its runner and the few
// internals a job needs; it keeps wiring only.

import { uiText } from '../../../public/scripts/ui-text.js';
import { formatLocaleSlots } from '../../../public/scripts/localization-format.js';
import { GENRES } from '../content/genres.js';
import { setGenerationOutcome } from '../generation-jobs.js';
import { normaliseBuilderSettings } from '../model-routing.js';
import { proseFor } from '../prompts/context.js';
import { OPEN_TABLE_ID } from '../rules/open-table.js';
import * as store from '../store/builds.js';
import { StoreError } from '../store/paths.js';
import { PART_LABELS, namesList } from './begin.js';
import { missingParts } from './compile.js';
import { unfinishedParts } from './kamige-run.js';
import { BUILD_LIMITS, partIdsOf } from './model.js';
import { BUILD_ACTIONS, BUSY_MESSAGE, executeBuildJob, planBuildRun } from './run.js';

export const KNOWN_GENRES = Object.freeze([...new Set([...Object.keys(GENRES), OPEN_TABLE_ID])]);
const BEFORE_FINISH = 'Before Play wrote the missing parts';

/** Whether the last version was kept for the same writing, and nothing but that writing has changed the build since. */
function keptBefore(root, id, build) {
    const last = store.listBuildVersions(root, id).at(-1);
    if (last?.name !== BEFORE_FINISH || last.readOnly) return false;
    const before = store.readBuildVersion(root, id, last.n).build;
    return partIdsOf(build.kind).every(part => {
        const [then, now] = [before.parts[part], build.parts[part]];
        return JSON.stringify(then.value) === JSON.stringify(now.value) || (then.status === 'empty' && now.by?.kind === 'model');
    });
}

const STOPPED = Object.freeze({ state: 'cancelled', reason: 'stopped', retryable: true });

export function buildJobKey(root, id) {
    return `${root}:build:${id}`;
}

const sameParts = (a = [], b = []) => a.length === b.length && a.every(part => b.includes(part));

/** What a screen may see of a running or finished job: ids, counts and states, never model text. */
export function buildJobView(job) {
    if (!job) return null;
    return {
        jobId: job.id,
        status: job.status,
        action: job.action,
        parts: [...(job.parts ?? [])],
        progress: job.progress ? JSON.parse(JSON.stringify(job.progress)) : null,
        startedAt: job.startedAt ?? null,
        deadlineAt: job.deadlineAt ?? null,
    };
}

/**
 * The parts Play has written before a kamige can begin: the required ones. A surprise has nobody to
 * write the rest later, so all of it is written.
 */
function partsToFinish(build) {
    if (build.kind !== 'kamige') throw new StoreError(400, 'bad_action', 'Only a kamige is written to its end before it is played.');
    const parts = unfinishedParts(build);
    const locked = missingParts(build).filter(part => build.parts[part].locked);
    if (locked.length) {
        throw new StoreError(409, 'part_locked', formatLocaleSlots(uiText('Locked and still empty: ${0}. Unlock what is listed in Kamige Maker, then press Play again.'), namesList(locked.map(part => PART_LABELS[part]))));
    }
    return parts.length && build.origin.kind === 'surprise' && build.sealed ? null : parts;
}

/** Keeps what the build holds before Play writes into it. A full list of versions says so with the button that was pressed. */
async function versionBefore(root, id) {
    try {
        await store.saveBuildVersion(root, id, { name: BEFORE_FINISH });
    } catch (error) {
        if (error?.code !== 'version_limit') throw error;
        throw new StoreError(409, 'version_limit', formatLocaleSlots(uiText('Play saves a version before it writes, and this kamige already keeps ${0}. Delete one you no longer need, then press Play again.'), BUILD_LIMITS.versions));
    }
}

/**
 * @param {object} host
 * @param {object} host.runner the story runner (jobs.js)
 * @param {(accountRoot: string) => Promise<string>} host.ready the feature root after recovery
 * @param {(root: string) => object} host.readValues the account's B&K settings values
 * @param {(root: string) => object|null} host.directoriesOf the account's folders
 * @param {(root: string, role: string, options: object) => Promise<{narrator: object|null, reason?: string, detail?: string}>} host.resolveNarrator
 * @param {(root: string, narrator: object|null, options: object) => Promise<object>} host.stepContext
 * @param {(root: string, build: object, options: object) => Promise<object>} host.sampleOpening writes a sample opening (builder/sample.js)
 */
export function createBuildJobs(host) {
    const { runner } = host;

    function planFor(root, build, body) {
        const values = host.readValues(root) ?? {};
        return planBuildRun(build, {
            action: body.action,
            parts: body.finish ? partsToFinish(build) : body.parts ?? null,
            thinking: normaliseBuilderSettings(values.builder).thinking,
            knownGenres: KNOWN_GENRES,
            instruction: body.instruction ?? '',
            chip: body.chip ?? null,
            finish: body.finish === true,
            root,
        });
    }

    function writableBuild(root, id, revision) {
        const found = store.requireBuild(root, id);
        if (found.readOnly) throw new StoreError(409, 'build_newer', `${found.notice}. Update Neconyan to change it.`);
        if (revision !== undefined && revision !== found.build.revision) {
            throw new StoreError(409, 'build_changed', 'This build changed on another screen. Reload it and try again.', { revision: found.build.revision });
        }
        return found.build;
    }

    /** How much work a request would be, before anything is sent: 'About 12 requests, 1 with thinking'. */
    async function estimate(accountRoot, id, body) {
        const root = await host.ready(accountRoot);
        return { plan: planFor(root, writableBuild(root, id), body) };
    }

    function liveJob(root, id) {
        return runner.liveFor(buildJobKey(root, id));
    }

    function joins(live, body) {
        if (live.action !== body.action) return false;
        if (body.action === 'questions' || body.action === 'review' || body.action === 'sample-opening') return true;
        // The player waits for the whole kamige: a run that is already writing it brings that nearer.
        if (body.finish) return true;
        if (body.action === 'revise' && ((live.instruction ?? '') !== (body.instruction ?? '') || (live.askedChip ?? null) !== (body.chip ?? null))) return false;
        return sameParts(live.askedParts ?? [], body.parts ?? []);
    }

    /**
     * Starts a job, or joins the live one when it was asked for the same thing.
     * @param {{revision?: number, action: string, parts?: string[], instruction?: string, chip?: string}} body
     */
    async function start(accountRoot, id, body, { retry = false, doneBefore = 0 } = {}) {
        const root = await host.ready(accountRoot);
        const live = liveJob(root, id);
        // A run that is already writing moves the revision along, which is no reason to turn Play away.
        let build = writableBuild(root, id, retry || (live && body.finish) ? undefined : body.revision);
        if (live) {
            if (joins(live, body)) return { status: 202, body: { joined: true, job: buildJobView(live), plan: live.plan } };
            throw new StoreError(409, 'build_busy', BUSY_MESSAGE, { job: buildJobView(live) });
        }
        let plan;
        try {
            plan = planFor(root, build, body);
        } catch (error) {
            // Retry after everything asked for was written: nothing is left to do.
            if ((retry || body.finish) && error?.code === 'nothing_to_write') return { status: 200, body: { joined: false, job: null, plan: null } };
            throw error;
        }
        // Play writes into the build itself, so what it holds now is kept as a version first.
        if (body.finish && !retry && partIdsOf(build.kind).some(part => build.parts[part].status !== 'empty') && !keptBefore(root, id, build)) {
            await versionBefore(root, id);
            if (liveJob(root, id)) return start(accountRoot, id, body, { retry, doneBefore });
            build = writableBuild(root, id);
            plan = planFor(root, build, body);
        }
        const values = host.readValues(root) ?? {};
        const job = runner.accept({
            key: buildJobKey(root, id),
            kind: 'build',
            root,
            buildId: id,
            action: plan.action,
            resumed: Boolean(retry),
            doneBefore,
            parts: plan.parts,
            askedParts: body.parts ?? [],
            // A revision carries what the player asked for; the chip is the one the plan settled on.
            instruction: body.instruction ?? '',
            askedChip: body.chip ?? null,
            chip: plan.chip ?? null,
            finish: body.finish === true,
            plan,
            // The settings the job runs on, read once now: a model changed mid-job affects the next job.
            snapshot: JSON.parse(JSON.stringify(values)),
            operationDeadlineMs: plan.operationDeadlineMs,
            stallTimeoutMs: plan.stallTimeoutMs,
        });
        if (!job) throw new StoreError(409, 'account_busy', 'This account is busy. Try again in a moment.');
        return { status: 202, body: { joined: false, job: buildJobView(job), plan } };
    }

    async function view(accountRoot, id) {
        const root = await host.ready(accountRoot);
        store.requireBuild(root, id);
        return { job: buildJobView(liveJob(root, id)) };
    }

    /** Stops the build's live job; what it already wrote stays. */
    function stop(root, id, reason = 'stopped') {
        const job = liveJob(root, id);
        if (!job) return null;
        if (reason === 'stopped') setGenerationOutcome(job, STOPPED);
        runner.abort(job.key, reason);
        return job;
    }

    /** Stop from a durable ticket; null when the ticket is not a live build job. */
    function stopForTicket(ticket) {
        const job = ticket.jobId ? runner.get(ticket.jobId) : null;
        if (job?.kind !== 'build' || !runner.isLive(job.id)) return null;
        setGenerationOutcome(job, STOPPED);
        runner.abort(job.key, 'stopped');
        return STOPPED;
    }

    /** Retry: the same request again; the build on disk decides what is still missing. */
    async function retry(accountRoot, ticket) {
        const run = ticket.run ?? {};
        if (!ticket.buildId || !BUILD_ACTIONS.includes(run.action)) {
            throw new StoreError(409, 'not_retryable', 'There is nothing left to try again here.');
        }
        const body = { action: run.action, parts: run.parts ?? null };
        if (typeof run.instruction === 'string') body.instruction = run.instruction;
        if (typeof run.chip === 'string') body.chip = run.chip;
        if (run.finish) body.finish = true;
        // The stopped job's count goes on from where it was, while the server still remembers that job.
        const before = ticket.jobId ? runner.get(ticket.jobId) : null;
        const same = before?.kind === 'build' && before.buildId === ticket.buildId && before.action === run.action;
        return start(accountRoot, ticket.buildId, body, { retry: true, doneBefore: same ? before.progress?.done ?? 0 : 0 });
    }

    async function execute(job) {
        if (job.abandoned) return;
        const root = job.root;
        await executeBuildJob(job, {
            directories: host.directoriesOf(root),
            knownGenres: KNOWN_GENRES,
            prose: proseFor(null, job.snapshot ?? {}),
            concurrency: job.snapshot?.concurrency,
            touch: () => runner.touch(job.id),
            contextFor: async ({ values, attemptTimeoutMs, deadlineAt, signal, narrate = false }) => {
                // `values` already holds this step's builder job model pinned first (plan.js stepRouting).
                const { narrator, reason = null, detail = '' } = await host.resolveNarrator(root, 'preparation', { values });
                // A sample opening's narration runs on this step's model as well, not on the Storyteller's.
                const routed = narrate && narrator?.routes ? { ...narrator, routes: { ...narrator.routes, story: narrator.routes.preparation } } : narrator;
                const jobContext = await host.stepContext(root, routed, {
                    signal,
                    attemptTimeoutMs,
                    deadlineAt,
                    onStep: () => runner.touch(job.id),
                });
                // The sample opening narrates as play does, so it also reads the Storyteller's orchestration and story calls.
                return { jobContext, binding: narrator?.binding ?? null, generate: narrator?.generate ?? null, orchestration: narrator?.orchestration, storyCalls: narrator?.storyCalls, reason, detail };
            },
            sampleOpening: (build, options) => host.sampleOpening(root, build, options),
        });
    }

    return { estimate, start, view, stop, stopForTicket, retry, execute, liveJob };
}
