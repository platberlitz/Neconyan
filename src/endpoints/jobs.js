import express from 'express';
import { randomUUID } from 'node:crypto';
import { acceptJob, clearFinishedJobs, dismissJob, explicitRetryRecovery, getJob, listJobs, requestCancellation, retryConversationFamily, retryRoleplayFamily, updateJob, validateOwner } from '../jobs/store.js';
import { abortJob, capacity, hasHandler, noteOwner, ownerCount } from '../jobs/runner.js';
import { readArtifact } from '../jobs/artifacts.js';
import { readAudioArtifact } from '../jobs/audio-artifacts.js';
import { roleplayAccountBase, withRoleplayAccount } from '../roleplay-store.js';
import { startOperation } from '../mewmory/operations.js';
import { retryConversationRoot } from '../generation/conversation-jobs.js';
import { retainConversationAutomaticAcceptance } from '../generation/conversation-effects.js';
import { decideJobApproval, readJobApproval } from '../generation/job-approvals.js';
import { closeUnstartedRoleplayWorkflow } from '../generation/roleplay-workflow-cancellation.js';
import { preserveRoleplayWorkflowReply, readRoleplayKeptReply, roleplayKeptReplyPending } from '../generation/roleplay-kept-reply.js';
import { requestRoleplayAgentStop } from '../generation/roleplay-agent-stop.js';
import { requestRoleplayCompanionStop } from '../generation/roleplay-companion-stop.js';
import { readRoleplayPreview, subscribeRoleplayPreview } from '../generation/roleplay-preview.js';
import { readConversationPreview, subscribeConversationPreview } from '../generation/conversation-preview.js';
import { applyRoleplayPreviewFrame, buildRoleplayPreviewFrame } from '../../public/scripts/neconyan-conversation/roleplay-preview-frames.js';
import { subscribeJobsChanged } from '../jobs/notifications.js';
import { getDiagnosticJobActivity } from '../diagnostic-activity.js';
import { assertScratchpadImageRetry } from '../scratchpad/images.js';
import { retryDistillJob } from '../labs/store.js';
import { retryApplicationJob } from '../operations/jobs.js';
import { uiText } from '../../public/scripts/ui-text.js';

export const router = express.Router();

function directoriesFor(request) {
    // Validate before any path is built from the handle, so a malformed handle
    // can never select another account's directory.
    const owner = validateOwner(request.user?.profile?.handle);
    const expected = request.get('X-Neconyan-Account');
    if (expected !== undefined && expected !== owner) {
        throw Object.assign(new Error('account_changed'), { status: 409 });
    }
    noteOwner(owner);
    return { owner, directories: request.user.directories };
}

function fail(response, error) {
    return response.status(error.status ?? 500).json({ error: error.message, code: error.code ?? null });
}

router.get('/list', (request, response) => {
    try {
        const { owner, directories } = directoriesFor(request);
        const includeDismissed = request.query?.includeDismissed === 'true';
        return response.json({ jobs: listJobs(directories, { owner, includeDismissed }) });
    } catch (error) {
        return fail(response, error);
    }
});

router.get('/capacity', (request, response) => {
    try {
        const { owner } = directoriesFor(request);
        // Global totals plus the caller's own count only; other account handles
        // and their job counts are not exposed.
        return response.json({ capacity: { ...capacity(), you: ownerCount(owner) } });
    } catch (error) {
        return fail(response, error);
    }
});

// One data-free change stream per browser account, shared by all its observers.
// The browser still fetches each saved job through the normal account checks.
router.get('/events', (request, response) => {
    try {
        const { owner } = directoriesFor(request);
        response.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' });
        response.flushHeaders();
        let pending = null;
        const send = text => {
            if (response.destroyed || response.writableEnded) return;
            if (response.writableLength > 64 * 1024) { response.end(); return; }
            try { response.write(text); response.flush?.(); } catch { response.end(); }
        };
        const unsubscribe = subscribeJobsChanged(change => {
            if (change.owner !== owner) return;
            if (change.diagnosticOnly) {
                send(`data: ${JSON.stringify({ diagnostics: { id: change.id, activity: getDiagnosticJobActivity(owner, change.id) } })}\n\n`);
                return;
            }
            if (pending) return;
            pending = setTimeout(() => { pending = null; send('data: {}\n\n'); }, 25);
        });
        const keepalive = setInterval(() => send(': keepalive\n\n'), 15000);
        const cleanup = () => { clearInterval(keepalive); clearTimeout(pending); unsubscribe(); };
        // Bun reports an abandoned stream on the request without closing the response.
        request.once('aborted', cleanup);
        response.once('finish', cleanup);
        response.once('close', cleanup);
        send('data: {}\n\n');
    } catch (error) { return fail(response, error); }
});

router.get('/:id', (request, response) => {
    try {
        const { owner, directories } = directoriesFor(request);
        const job = getJob(directories, request.params.id);
        if (job && job.owner !== owner) return response.status(404).json({ error: uiText('That job could not be found.') });
        if (!job) return response.status(404).json({ error: 'That job could not be found.' });
        response.set('X-Neconyan-Job', job.id);
        return response.json({ job, diagnostics: getDiagnosticJobActivity(owner, job.id) });
    } catch (error) {
        return fail(response, error);
    }
});

router.get('/:id/result', (request, response) => {
    try {
        const { owner, directories } = directoriesFor(request);
        const job = getJob(directories, request.params.id);
        if (!job || job.owner !== owner) return response.status(404).json({ error: 'That job could not be found.' });
        const result = readArtifact(directories, job.id, 'result');
        if (result === undefined) return response.status(409).json({ error: uiText('This job has not finished, so there is no result yet.') });
        return response.json(result);
    } catch (error) {
        return fail(response, error);
    }
});

router.get('/:id/preview', (request, response) => {
    try {
        const { owner, directories } = directoriesFor(request);
        const job = getJob(directories, request.params.id);
        if (!job || job.owner !== owner || !['media.roleplay-workflow', 'conversation.reply', 'conversation.rewrite'].includes(job.type)) return response.sendStatus(404);
        const conversation = ['conversation.reply', 'conversation.rewrite'].includes(job.type);
        // An already-open older browser reads only `preview` frames, and any frame
        // resets its silence timer, so unreadable deltas would leave it on the
        // opening snapshot forever. Only readers that opt in with ?frames=delta
        // get diffs; every other Roleplay reader keeps the full snapshots and the
        // previous 250ms cadence, the same data budget as before.
        const deltas = !conversation && request.query?.frames === 'delta';
        const base = { owner, directories };
        const account = job.intent.media;
        const initial = conversation ? readConversationPreview(owner, job.id) : withRoleplayAccount(base, account, () => readRoleplayPreview({ ...base, job }));
        response.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' });
        response.flushHeaders();
        const send = value => {
            if (response.destroyed || response.writableEnded) return;
            // A slow/disconnected reader must never hold up the generation worker.
            if (response.writableLength > 1024 * 1024) { response.end(); return; }
            // The client clock may differ, and the retained preview can be old.
            try { response.write(`data: ${JSON.stringify({ ...value, serverTime: Date.now() })}\n\n`); response.flush?.(); } catch { response.end(); }
        };
        // Roleplay frames are diffs against what this connection actually wrote, so a
        // growing reply travels as small appends instead of a repeated full snapshot.
        // Opted-in writes happen at most once per 100ms (leading and trailing); stage,
        // candidate and Companion-result changes are progress the reader waits for and
        // skip the limit. Non-opted-in Roleplay keeps full snapshots at 250ms, and
        // Conversation its unchanged full snapshots every 50ms.
        const previewInterval = 50;
        const roleplayInterval = deltas ? 100 : 250;
        let nextPreview = null, previewTimer = null;
        let baseline = null, queued = null, draining = false, lastWrite = 0;
        function bypassesTiming(preview) {
            return !baseline
                || baseline.stage !== preview.stage
                || baseline.childId !== preview.childId
                || baseline.inChatAgentCompanionResults !== preview.inChatAgentCompanionResults
                || baseline.inChatAgentPostProgress !== preview.inChatAgentPostProgress;
        }
        function onDrain() {
            draining = false;
            const preview = queued;
            queued = null;
            if (preview) deliver(preview);
        }
        function writePreview(preview) {
            if (response.destroyed || response.writableEnded) return;
            // A slow/disconnected reader must never hold up the generation worker.
            if (response.writableLength > 1024 * 1024) { response.end(); return; }
            const frame = deltas ? buildRoleplayPreviewFrame(baseline, preview) : { preview };
            try {
                // 'drain' only follows a write() that reported the buffer full, so the
                // pause starts from that false; a length guess alone could wait forever.
                const flushed = response.write(`data: ${JSON.stringify({ ...frame, serverTime: Date.now() })}\n\n`);
                response.flush?.();
                if (flushed === false && !draining) { draining = true; response.once('drain', onDrain); }
            } catch { response.end(); return; }
            // The baseline mirrors what the reader holds, including this final frame.
            baseline = frame.delta ? applyRoleplayPreviewFrame(baseline, frame) : preview;
            lastWrite = Date.now();
        }
        function deliver(preview) {
            if (response.destroyed || response.writableEnded) return;
            if (bypassesTiming(preview)) {
                clearTimeout(previewTimer);
                previewTimer = null;
                if (draining) { queued = preview; return; }
                queued = null;
                return writePreview(preview);
            }
            // While the socket drains or the limit window is open, only the newest
            // preview is kept; a burst coalesces into a single write.
            if (draining || previewTimer) { queued = preview; return; }
            const remaining = roleplayInterval - (Date.now() - lastWrite);
            if (remaining <= 0) return writePreview(preview);
            queued = preview;
            previewTimer = setTimeout(() => {
                previewTimer = null;
                const pending = queued;
                queued = null;
                if (pending) deliver(pending);
            }, remaining);
        }
        const subscribe = conversation ? subscribeConversationPreview : subscribeRoleplayPreview;
        const unsubscribe = subscribe(owner, job.id, preview => {
            nextPreview = preview;
            if (!conversation) return deliver(preview);
            if (previewTimer) return;
            previewTimer = setTimeout(() => {
                previewTimer = null;
                send({ preview: nextPreview });
            }, previewInterval);
        });
        // A Conversation preview always reads back an object; only Roleplay needs
        // a full opening frame when nothing is retained yet.
        const opening = conversation ? initial
            : initial ?? { stage: 'preparing', text: '', name: job.intent.request.worldInfo?.speakerNames?.character };
        send({ preview: opening });
        if (!conversation) baseline = opening;
        const terminal = new Set(['completed', 'cancelled', 'failed', 'interrupted', 'conflict']);
        // Reading the job and the protected account blocks the server while it runs, so
        // re-read only after a job change, with a slow fallback, and send a cheap
        // keepalive every second so the reader can tell the stream is still open.
        let changed = false, lastCheck = 0;
        const unsubscribeJobs = subscribeJobsChanged(change => {
            if (change.owner !== owner || change.diagnosticOnly) return;
            changed = true;
            // A terminal state written by this job can be delivered now instead
            // of on the next one-second tick. The tick stays as a fallback.
            if (change.id !== job.id || !terminal.has(change.state)) return;
            setImmediate(() => {
                if (response.destroyed || response.writableEnded) return;
                check();
            });
        });
        const check = () => {
            changed = false;
            lastCheck = Date.now();
            try {
                const current = conversation ? getJob(directories, job.id) : withRoleplayAccount(base, account, () => getJob(directories, job.id));
                if (!current || terminal.has(current.state)) {
                    if (nextPreview) {
                        if (conversation) send({ preview: nextPreview });
                        else { clearTimeout(previewTimer); previewTimer = null; queued = null; writePreview(nextPreview); }
                    }
                    send({ state: current?.state ?? 'missing', error: current?.error ?? null, result: current?.result ?? null });
                    response.end();
                } else response.write(': keepalive\n\n');
            } catch { response.end(); }
        };
        const tick = () => {
            if (changed || Date.now() - lastCheck >= 15000) return check();
            if (response.destroyed || response.writableEnded) return;
            try { response.write(': keepalive\n\n'); } catch { response.end(); }
        };
        const timer = setInterval(tick, 1000);
        let cleaned = false;
        const cleanup = () => {
            if (cleaned) return;
            cleaned = true;
            clearInterval(timer); clearTimeout(previewTimer); previewTimer = null; queued = null;
            response.off('drain', onDrain);
            unsubscribe(); unsubscribeJobs();
        };
        request.once('aborted', cleanup);
        response.once('finish', cleanup);
        response.once('close', cleanup);
        check();
    } catch (error) { return fail(response, error); }
});

router.get('/:id/audio/:name', (request, response) => {
    try {
        const { owner, directories } = directoriesFor(request);
        const job = getJob(directories, request.params.id);
        if (!job || job.owner !== owner) return response.status(404).json({ error: 'That job could not be found.' });
        const base = roleplayAccountBase(directories);
        const read = () => readAudioArtifact(directories, job.id, request.params.name);
        const account = job.intent?.request?.account ?? job.intent?.media ?? job.intent?.roleplay
            ?? (job.type === 'conversation.participant' ? readArtifact(directories, job.id, 'request')?.speechAccount : null);
        const artifact = base ? withRoleplayAccount(base, account, read) : read();
        if (typeof artifact?.base64 !== 'string' || !/^audio\/[a-z0-9.+-]+$/i.test(artifact?.mimeType || '')) {
            return response.status(404).json({ error: 'That audio could not be found.' });
        }
        response.set('X-Content-Type-Options', 'nosniff');
        response.type(artifact.mimeType);
        return response.send(Buffer.from(artifact.base64, 'base64'));
    } catch (error) {
        return fail(response, error);
    }
});

router.get('/:id/approval/:approval', (request, response) => {
    try {
        const { owner, directories } = directoriesFor(request);
        const job = getJob(directories, request.params.id);
        if (!job || job.owner !== owner) return response.status(404).json({ error: 'That job could not be found.' });
        return response.json(readJobApproval({ owner, directories, job }, request.params.approval));
    } catch (error) { return fail(response, error); }
});

router.post('/:id/approval/:approval', (request, response) => {
    try {
        const { owner, directories } = directoriesFor(request);
        const job = getJob(directories, request.params.id);
        if (!job || job.owner !== owner) return response.status(404).json({ error: 'That job could not be found.' });
        return response.json(decideJobApproval({ owner, directories, job }, { id: request.params.approval,
            proposalHash: request.body?.proposalHash, decision: request.body?.decision }));
    } catch (error) { return fail(response, error); }
});

// Source-bound work needs native preparation and permanent acceptance receipts.
// The generic route cannot create that authority from browser-supplied intent.
// Every native namespace is refused, and so is any type that has a handler.
const RESERVED_JOB_NAMESPACES = /^(bk|conversation|creator|labs|media|meower|mewmory|operations|roleplay|scratchpad)\./;
const BK_GENERATION_TYPE = 'bk.generate';

// Boxes & Kitties tickets are stopped and retried by the play service itself,
// through the same fence its own routes use, never by a generic requeue.
async function boxesAndKittiesGenerations() {
    await import('../boxes-and-kitties/service.js');
    return import('../boxes-and-kitties/generation-jobs.js');
}

router.post('/submit', (request, response) => {
    try {
        const { owner, directories } = directoriesFor(request);
        const body = request.body ?? {};
        if (RESERVED_JOB_NAMESPACES.test(String(body.type)) || hasHandler(body.type)) {
            return response.status(400).json({ error: 'This job cannot be accepted this way.' });
        }
        const accepted = acceptJob(directories, {
            owner,
            type: body.type,
            mutating: body.mutating,
            submissionKey: body.submissionKey,
            intent: body.intent,
            label: body.label,
            target: body.target,
            config: body.config,
            credentialRef: body.credentialRef,
            automatic: body.automatic,
        });
        response.set('X-Neconyan-Job', accepted.job.id);
        return response.status(accepted.created ? 202 : 200).json({ job: accepted.job, created: accepted.created });
    } catch (error) {
        // The body parser rejects an oversized intent before this handler; the
        // store rejects an intent that would not fit the job store.
        return fail(response, error);
    }
});

router.post('/clear-history', (request, response) => {
    try {
        const { owner, directories } = directoriesFor(request);
        const { removed = 0, dismissed = 0, remaining = 0 } = clearFinishedJobs(directories, { owner });
        return response.json({ removed, dismissed, remaining });
    } catch (error) {
        return fail(response, error);
    }
});

router.post('/:id/cancel', async (request, response) => {
    try {
        const { owner, directories } = directoriesFor(request);
        const job = getJob(directories, request.params.id);
        if (!job || job.owner !== owner) return response.status(404).json({ error: 'That job could not be found.' });
        if (job.type === BK_GENERATION_TYPE) {
            const generations = await boxesAndKittiesGenerations();
            await generations.stopGeneration({ root: directories.root, directories, owner, id: job.id });
            return response.json({ job: getJob(directories, job.id) });
        }
        await retainConversationAutomaticAcceptance(request, job);
        if (requestRoleplayAgentStop({ owner, directories, job: getJob(directories, job.id) })) {
            return response.json({ job: getJob(directories, job.id) });
        }
        const requested = requestCancellation(directories, job.id, { reason: request.body?.reason ?? null });
        // A reply may own retrieval work below a workflow child. Stop every
        // owned controller after the complete cancellation is durable.
        const pending = [requested.job.id];
        const visited = new Set();
        for (const id of pending) {
            if (visited.has(id)) continue;
            visited.add(id);
            const current = getJob(directories, id);
            if (!current || current.owner !== owner) continue;
            pending.push(...(current.children ?? []));
            abortJob(id);
        }
        // A root that became terminal in this request has no running reply
        // child left to keep its text. Save the chunks that already finished.
        const stopped = getJob(directories, job.id);
        if (stopped?.type === 'media.roleplay-workflow' && stopped.state === 'cancelled' && !stopped.parentId) {
            try { preserveRoleplayWorkflowReply({ owner, directories, job: stopped }, { code: 'JOB_CANCELLED' }); } catch (keepError) {
                console.warn('[Roleplay] The finished part of a stopped reply could not be preserved.', keepError?.message ?? keepError);
            }
        }
        closeUnstartedRoleplayWorkflow({ owner, directories, job: getJob(directories, job.id) });
        return response.json({ job: requested.job });
    } catch (error) {
        return fail(response, error);
    }
});

router.post('/:id/companions/stop', (request, response) => {
    try {
        const { owner, directories } = directoriesFor(request);
        const job = getJob(directories, request.params.id);
        if (!job || job.owner !== owner) return response.status(404).json({ error: 'That job could not be found.' });
        const stopped = requestRoleplayCompanionStop({ owner, directories, job, agentId: request.body?.agentId });
        return response.json({ stopped });
    } catch (error) {
        return fail(response, error);
    }
});

router.post('/:id/dismiss', (request, response) => {
    try {
        const { owner, directories } = directoriesFor(request);
        const job = getJob(directories, request.params.id);
        if (!job || job.owner !== owner) return response.status(404).json({ error: 'That job could not be found.' });
        return response.json({ job: dismissJob(directories, job.id).job });
    } catch (error) {
        return fail(response, error);
    }
});

router.post('/:id/retry', async (request, response) => {
    try {
        const { owner, directories } = directoriesFor(request);
        const job = getJob(directories, request.params.id);
        if (!job || job.owner !== owner) return response.status(404).json({ error: 'That job could not be found.' });
        if (job.type === BK_GENERATION_TYPE) {
            const generations = await boxesAndKittiesGenerations();
            await generations.retryGeneration({ root: directories.root, directories, owner, id: job.id });
            return response.json({ job: getJob(directories, job.id) });
        }
        if (!['failed', 'interrupted'].includes(job.state)) return response.status(409).json({ error: uiText('Only jobs that failed or were interrupted can be tried again.') });
        if (job.type === 'labs.distill') return response.json({ job: retryDistillJob({ owner, directories }, job) });
        if (job.type.startsWith('operations.') && job.intent?.operations) {
            return response.json({ job: retryApplicationJob({ owner, directories }, job) });
        }
        assertScratchpadImageRetry(directories, job);
        if (job.type === 'media.roleplay-workflow') {
            return withRoleplayAccount({ directories, owner }, job.intent.media, () => {
                if (readRoleplayKeptReply({ directories, jobId: job.id })?.state === 'done'
                    || roleplayKeptReplyPending({ directories, jobId: job.id })) {
                    return response.status(409).json({ error: uiText('This reply has already been saved or is still being saved.') });
                }
                return response.json({ job: retryRoleplayFamily(directories, job.id, owner).job });
            });
        }
        if (job.type === 'roleplay.candidate' && job.parentId) {
            return response.status(409).json({ error: uiText('Retry the Roleplay reply rather than an individual step.') });
        }
        if (job.type === 'conversation.reply' && (job.children ?? []).length) {
            return response.json({ job: retryConversationFamily(directories, job.id).job });
        }
        if (job.type === 'conversation.reply' && readArtifact(directories, job.id, 'request') === undefined) {
            return response.json({ job: await retryConversationRoot(request, job) });
        }
        if (job.error?.status === 409 && ['mewmory.index', 'mewmory.recall'].includes(job.type)) {
            const accepted = await startOperation(directories, owner, job.type.split('.')[1], {
                ...job.intent, submissionKey: randomUUID(),
            }, { retryOf: job.id });
            return response.json(accepted);
        }
        return response.json({ job: updateJob(directories, job.id, current => ({ state: 'queued', finishedAt: null, error: null, dismissed: false, dismissedReason: undefined, ...explicitRetryRecovery(current) })).job });
    } catch (error) {
        return fail(response, error);
    }
});
