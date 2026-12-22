import { groupSpeakerSubject, showAgentProgressToast } from './agent-progress-toast.js';

export const POST_GEN_PROGRESS_TITLE = 'Agent changes';

const TERMINAL_PHASES = new Set(['done', 'failed', 'stopped']);

/**
 * Reads a Post-Gen Agent result as a chip on the progress toast.
 * @param {object} result
 * @returns {{status: string, label?: string, detail?: string}}
 */
export function describePromptTransformProgress(result) {
    switch (result?.status) {
        case 'changed': return { status: 'changed' };
        case 'unchanged': return { status: 'unchanged' };
        case 'refused': return { status: 'warning', label: 'Refused' };
        case 'truncated': return { status: 'warning', label: 'Ran out of room' };
        case 'empty-response': return { status: 'warning', label: 'Empty reply' };
        case 'error': return { status: 'error', detail: String(result.error ?? '') };
        case 'cancelled': return { status: 'cancelled' };
        default: return { status: 'skipped' };
    }
}

function readProgress(message) {
    const progress = message?.extra?.inChatAgentPostProgress;
    if (!progress || typeof progress !== 'object' || !Array.isArray(progress.agents)) return null;
    const agents = progress.agents.filter(agent => agent && agent.id !== undefined && agent.id !== null);
    return { phase: String(progress.phase || 'running'), agents };
}

/**
 * Shows the 'Agent changes' progress toast while a server Roleplay reply runs its
 * Post-Gen Agents. The server publishes each Agent's state with the reply preview;
 * this follows the preview as it is drawn, so a reload or reconnect picks the run
 * up where it is and a finished run never comes back.
 * @param {object} [options]
 * @param {Document} [options.documentRef]
 * @param {() => boolean} [options.isEnabled]
 * @param {() => boolean} [options.isGroupChat] A group chat is open, so the toast names the speaker.
 * @param {object} [options.toastOptions]
 * @returns {() => void} Removes the listeners.
 */
export function installRoleplayPreviewPostGenProgress({ documentRef = globalThis.document, isEnabled = () => true, isGroupChat = () => false, toastOptions = {} } = {}) {
    if (!documentRef || typeof documentRef.addEventListener !== 'function') return () => {};
    const jobs = new Map();
    const elements = new Map();

    const forgetElements = jobId => {
        for (const [element, id] of elements) {
            if (id === jobId) elements.delete(element);
        }
    };

    const finishJob = (jobId, outcome) => {
        const job = jobs.get(jobId);
        if (!job) return;
        jobs.delete(jobId);
        forgetElements(jobId);
        if (!job.finished) job.toast.finish(outcome);
    };

    const startJob = (id, progress, element, message) => {
        const toast = showAgentProgressToast({
            ...toastOptions,
            key: `post-gen:job:${id}`,
            kind: 'post-gen',
            title: POST_GEN_PROGRESS_TITLE,
            subject: groupSpeakerSubject(message, isGroupChat()),
            agents: progress.agents.map(agent => ({ id: agent.id, name: agent.name || 'In-Chat Agent' })),
        });
        if (toast.dismissed) return null;
        const job = { toast, statuses: new Map(), finished: false };
        jobs.set(id, job);
        if (element) elements.set(element, id);
        return job;
    };

    const sync = (job, progress) => {
        const { toast } = job;
        for (const agent of progress.agents) {
            const key = String(agent.id);
            const status = String(agent.status || 'pending');
            const signature = `${status}:${agent.error ?? ''}`;
            if (job.statuses.get(key) === signature) continue;
            job.statuses.set(key, signature);
            if (status === 'pending') continue;
            if (status === 'running') {
                toast.markRunning(key);
                continue;
            }
            const { status: chipStatus, ...chip } = describePromptTransformProgress(agent);
            toast.setStatus(key, chipStatus, chip);
        }
        if (TERMINAL_PHASES.has(progress.phase)) {
            job.finished = true;
            toast.finish({ failed: progress.phase === 'failed', cancelled: progress.phase === 'stopped' });
            return;
        }
        toast.setCombining(progress.phase === 'combining');
    };

    const onRendered = event => {
        const { message, element, jobId } = event?.detail ?? {};
        const id = String(jobId ?? '');
        if (!id) return;
        const progress = readProgress(message);
        let job = jobs.get(id);
        if (job && element) elements.set(element, id);
        if (!progress) {
            // The server cleared its progress without a final state, so the run ended
            // somewhere the toast cannot describe; close it as finished.
            if (job) finishJob(id, {});
            return;
        }
        const live = !TERMINAL_PHASES.has(progress.phase) && progress.agents.length > 0;
        if (job?.finished || job?.toast.dismissed) {
            // A retried pass starts over with a fresh toast; anything else about a
            // finished or closed toast is old news.
            if (!live || !job.finished) return;
            jobs.delete(id);
            forgetElements(id);
            job = null;
        }
        if (!job) {
            if (!live || !isEnabled()) return;
            job = startJob(id, progress, element, message);
            if (!job) return;
        }
        sync(job, progress);
    };

    const onRemoved = event => {
        const id = elements.get(event?.detail?.element);
        if (id) finishJob(id, {});
    };

    documentRef.addEventListener('neconyan:roleplay-preview-rendered', onRendered);
    documentRef.addEventListener('neconyan:roleplay-preview-removed', onRemoved);
    return () => {
        documentRef.removeEventListener?.('neconyan:roleplay-preview-rendered', onRendered);
        documentRef.removeEventListener?.('neconyan:roleplay-preview-removed', onRemoved);
        for (const [id, job] of [...jobs]) {
            jobs.delete(id);
            if (!job.finished) job.toast.dismiss();
        }
        elements.clear();
    };
}
