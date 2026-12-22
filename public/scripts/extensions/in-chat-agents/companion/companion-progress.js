import { uiText } from '../../../ui-text.js';
import { groupSpeakerSubject, showAgentProgressToast } from '../agent-progress-toast.js';

export const COMPANION_PROGRESS_TITLE = 'Companion agents';
export const COMPANION_GROUP_TURN_SUBJECT = uiText('whole turn');

/**
 * Maps a stored Companion result to a progress chip, or null while it has not settled.
 * @param {object|null|undefined} result
 * @returns {{status: string, label?: string, detail?: string}|null}
 */
export function describeCompanionProgress(result) {
    if (!result || typeof result !== 'object') return null;
    switch (result.status) {
        case 'pending':
            return { status: 'running' };
        case 'done':
            if (!result.lastRunError) return { status: 'done' };
            return result.lastRunFailureKind === 'cancelled'
                ? { status: 'cancelled', detail: String(result.lastRunError) }
                : { status: 'error', detail: String(result.lastRunError) };
        case 'cancelled':
            return { status: 'cancelled', detail: String(result.error || '') };
        case 'error':
            return result.failureKind === 'refusal'
                ? { status: 'warning', label: 'Refused', detail: String(result.error || '') }
                : { status: 'error', detail: String(result.error || '') };
        default:
            return null;
    }
}

const fingerprint = result => (result && typeof result === 'object'
    ? JSON.stringify([result.status, result.updatedAt ?? '', result.lastRunError ?? '', result.error ?? ''])
    : '');

/**
 * Follows one Companion run on a progress toast. A Companion counts as settled once its
 * stored result leaves 'pending' or differs from the one it had when the run began, so a
 * Companion the run passed over finishes as 'Skipped' rather than 'Done'.
 * @param {object} options
 * @param {string} options.key
 * @param {Array<{id: string, name?: string}>} options.agents
 * @param {() => Record<string, object>|null|undefined} options.readResults
 * @param {(sync: () => void) => (() => void)|void} [options.subscribe]
 * @param {object} [options.toastOptions] Extra options for showAgentProgressToast.
 * @param {string} [options.subject] Group member the run is for, or the whole group turn.
 */
export function trackCompanionRunProgress({ key, agents = [], readResults, subscribe, toastOptions = {}, subject = '' }) {
    const list = [];
    const seen = new Set();
    for (const agent of agents) {
        const id = String(agent?.id ?? '');
        if (!id || seen.has(id)) continue;
        seen.add(id);
        list.push({ id, name: String(agent.name || agent.agentName || 'Companion') });
    }
    if (!list.length || typeof readResults !== 'function') return null;
    const read = () => {
        try {
            const results = readResults();
            return results && typeof results === 'object' ? results : {};
        } catch {
            return {};
        }
    };
    const initial = read();
    const before = new Map(list.map(agent => [agent.id, fingerprint(initial[agent.id])]));
    const toast = showAgentProgressToast({
        ...toastOptions,
        key,
        kind: 'companion',
        title: COMPANION_PROGRESS_TITLE,
        subject,
        translateSubject: subject === COMPANION_GROUP_TURN_SUBJECT,
        agents: list,
    });
    if (!toast || toast.dismissed) return null;

    const running = new Set();
    const settled = new Map();
    const sync = () => {
        if (finished) return;
        const results = read();
        for (const agent of list) {
            if (settled.has(agent.id)) continue;
            const result = results[agent.id];
            if (result?.status === 'pending') {
                if (!running.has(agent.id)) {
                    running.add(agent.id);
                    toast.markRunning(agent.id);
                }
                continue;
            }
            if (!running.has(agent.id) && fingerprint(result) === before.get(agent.id)) continue;
            const progress = describeCompanionProgress(result);
            if (!progress) continue;
            settled.set(agent.id, progress.status);
            toast.setStatus(agent.id, progress.status, progress);
        }
    };
    let finished = false;
    const unsubscribe = typeof subscribe === 'function' ? subscribe(sync) : null;
    sync();

    return {
        toast,
        sync,
        /**
         * @param {{current?: boolean, cancelled?: boolean}} [outcome] A run whose chat or reply
         * changed underneath it closes its toast at once.
         */
        finish({ current = true, cancelled = false } = {}) {
            if (finished) return;
            sync();
            finished = true;
            if (typeof unsubscribe === 'function') unsubscribe();
            if (!current) {
                toast.dismiss();
                return;
            }
            const statuses = [...settled.values()];
            const failed = statuses.length > 0 && statuses.every(status => status === 'error' || status === 'warning');
            toast.finish({ failed, cancelled });
        },
    };
}

/**
 * Server-run Roleplay replies show Companion progress through the live preview row.
 * Every Companion the preview has shown as pending joins the toast for that job.
 * @param {object} [options]
 * @param {Document} [options.documentRef]
 * @param {() => boolean} [options.isEnabled]
 * @param {() => boolean} [options.isGroupChat] A group chat is open, so the toast names the speaker.
 * @param {object} [options.toastOptions]
 * @returns {() => void} Removes the listeners.
 */
export function installRoleplayPreviewCompanionProgress({ documentRef = globalThis.document, isEnabled = () => true, isGroupChat = () => false, toastOptions = {} } = {}) {
    if (!documentRef || typeof documentRef.addEventListener !== 'function') return () => {};
    const jobs = new Map();
    const elements = new Map();

    const finishJob = (jobId, outcome) => {
        const job = jobs.get(jobId);
        if (!job) return;
        jobs.delete(jobId);
        for (const [element, id] of elements) {
            if (id === jobId) elements.delete(element);
        }
        job.tracker?.finish(outcome);
    };

    const onRendered = event => {
        const { message, element, jobId } = event?.detail ?? {};
        const id = String(jobId ?? '');
        if (!id) return;
        if (element && jobs.has(id)) elements.set(element, id);
        const results = message?.extra?.inChatAgentCompanionResults;
        const latest = results && typeof results === 'object' ? results : {};
        const job = jobs.get(id);
        if (!job) {
            const pending = Object.entries(latest).filter(([, result]) => result?.status === 'pending');
            if (!pending.length || !isEnabled()) return;
            const created = { latest, tracker: null, agentIds: pending.map(([agentId]) => agentId) };
            created.tracker = trackCompanionRunProgress({
                key: `companion:job:${id}`,
                agents: pending.map(([agentId, result]) => ({ id: agentId, name: result?.agentName })),
                readResults: () => created.latest,
                toastOptions,
                subject: groupSpeakerSubject(message, isGroupChat()),
            });
            if (created.tracker) {
                jobs.set(id, created);
                if (element) elements.set(element, id);
            }
            return;
        }
        job.latest = latest;
        // An empty frame means the job paused for a review or gave up on its Companions,
        // so the toast closes without claiming they finished.
        if (!job.agentIds.some(agentId => latest[agentId])) {
            finishJob(id, { current: false });
            return;
        }
        job.tracker.sync();
        if (!job.agentIds.some(agentId => latest[agentId]?.status === 'pending')) finishJob(id, { current: true });
    };

    const onRemoved = event => {
        const id = elements.get(event?.detail?.element);
        if (id) finishJob(id, { current: true });
    };

    documentRef.addEventListener('neconyan:roleplay-preview-rendered', onRendered);
    documentRef.addEventListener('neconyan:roleplay-preview-removed', onRemoved);
    return () => {
        documentRef.removeEventListener?.('neconyan:roleplay-preview-rendered', onRendered);
        documentRef.removeEventListener?.('neconyan:roleplay-preview-removed', onRemoved);
        for (const id of [...jobs.keys()]) finishJob(id, { current: false });
    };
}
