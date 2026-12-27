import { generationBlockedNotice } from '../generation-outcome-ui.js';
/**
 * Observe server-owned Conversation jobs without re-running their work.
 *
 * The browser accepted a submission; the server appends the user messages and,
 * later, the reply bubbles. Observation only polls the job log and reads the
 * authoritative store back, then repaints. It never calls a generation or
 * delivery function, so a reload or a second tab cannot execute a reply twice.
 */
import { cancelJob, listJobs, observeJob, TERMINAL } from '../jobs.js';
import { noticeReasoningStepDowns } from '../reasoning-step-down-notice.js';
import { getCurrentUserHandle } from '../user.js';
import { conversationImageOrigin, imageInputIssueDetail, isImageInputIssue } from '../prompt-media-policy.js';
import { getCharacterChatName } from '../character-names.js';
import { localizeMessage, t } from '../i18n.js';
import { roleplayReplyNotice } from '../roleplay-reply-notice.js';
import { isAwaited, settleAwaited, wasSentHere } from './awaited-replies.js';
import { SAFE_TOAST_OPTIONS } from './constants.js';
import { getConversationGroupById } from './context.js';
import { getCharacterForAvatar } from './media.js';
import { presentPendingConversationClaims } from './presentation.js';
import { scheduleInterfaceRefresh } from './render-scheduler.js';
import { refreshConversationStore } from './store-sync.js';
import { reviewAssistantJobChildren } from '../neconyan-assistant-job-review.js';
import { observeNativeConversationPreview } from './native-preview.js';

const OBSERVED_ROOT_TYPES = new Set(['conversation.reply', 'conversation.rewrite', 'conversation.selfie', 'conversation.schedule', 'conversation.summary']);
const observed = new Map();
const readbacks = new Map();
const mergeWarnings = new Set();
/** Jobs that had already finished when this page first listed them, by account. Their notices are old news. */
const finishedBefore = new Map();
function readback(account) {
    const pending = readbacks.get(account);
    if (pending) {
        pending.again = true;
        return pending.promise;
    }
    const entry = { again: false, promise: null };
    entry.promise = (async () => {
        let changed = false;
        do {
            entry.again = false;
            const result = await refreshConversationStore(account);
            if (account !== getCurrentUserHandle()) throw new Error('account_changed');
            // Polling the same conflicting versions cannot repair them. Keep the
            // local edits available and let the user decide when to reload.
            if (result?.conflict) {
                if (!mergeWarnings.has(account)) {
                    mergeWarnings.add(account);
                    globalThis.toastr?.warning?.('Conversation changed on another device. Copy any unsaved edits before reloading to see the saved replies.');
                }
                return false;
            }
            mergeWarnings.delete(account);
            changed ||= result?.changed === true;
        } while (entry.again);
        // Present after each successful merge so a closed workspace still badges,
        // and a reopened one narrates. Never await: playback must not pin polling.
        void presentPendingConversationClaims(account);
        if (changed) scheduleInterfaceRefresh({ syncControls: false });
    })().finally(() => readbacks.delete(account));
    readbacks.set(account, entry);
    return entry.promise;
}

/**
 * A reply job the server refused for an image (its error carries the code ROLEPLAY_IMAGE_INPUT) raises the one actionable notice
 * (showImageChoiceNotice in prompt-media-ui.js), with the job's own message as the reason. Only reply jobs are reported here: the
 * rewrite, selfie and schedule jobs are waited for by the call that started them, which reports their failure itself.
 * A blocked reply and a refused Reasoning Effort have their own notices below; any other failure is told only for a reply asked for here.
 * Its origin is the job's own: the thread and branch the job record names (intent.target, and the branch's createdAt on job.target),
 * and the account that observes it. The record has no lifetimeSeed, so createdAt tells a later branch that reuses the id apart.
 * @returns {boolean} True when the notice was raised.
 */
function raiseReplyImageRefusal(job, account) {
    if (job?.type !== 'conversation.reply' || job.state === 'completed' || !TERMINAL.has(job.state) || !isImageInputIssue(job.error)) return false;
    const { avatar, groupId, personaId, branchId } = job.intent?.target ?? {};
    const origin = conversationImageOrigin({ avatar, groupId, personaId, branchId, createdAt: job.target?.createdAt }, account);
    globalThis.dispatchEvent(new CustomEvent('neconyan:image-input-refused', { detail: imageInputIssueDetail(job.error, origin) }));
    return true;
}

/** Say who did not reply, and why. Only an error the server made safe to show names its speakers; any other keeps its text in the console. */
function tellFailedReply({ error, intent }) {
    const { avatar, groupId, personaId } = intent?.target ?? {};
    const name = error.speakers?.join(', ') || (groupId ? getConversationGroupById(groupId, { personaId })?.name
        : avatar && getCharacterChatName(getCharacterForAvatar(avatar))) || t`Someone`;
    const { title, message } = roleplayReplyNotice(error, 'failed');
    globalThis.toastr?.error?.([t`${name} could not finish the reply.`, error.speakers && localizeMessage(message) || t`Try again.`].join(' '), title, SAFE_TOAST_OPTIONS);
}

const pageVisible = () => globalThis.document?.visibilityState !== 'hidden';
/** Failed replies another page sent, which this page tells after a wait if nobody else has. */
const waiting = new Set();

/** Tell a failed reply once across tabs. Nobody would see a toast on a hidden page, so there it stays awaited until a page is looked at. */
function tellAwaitedFailure(job, account) {
    const tell = () => { if (pageVisible() && settleAwaited(job.id, account)) tellFailedReply(job); };
    if (wasSentHere(job.id)) return tell();
    if (!pageVisible() || waiting.has(job.id) || !isAwaited(job.id, account)) return;
    waiting.add(job.id);
    // Uneven, because after a reload no page knows it was the sender, and two that wait equally long would both speak.
    setTimeout(() => {
        waiting.delete(job.id);
        if (account === getCurrentUserHandle()) tell();
    }, 1000 + Math.random() * 2000);
}

/** Watch a native root job and merge its saved messages as they appear. */
export function observeNativeConversationJob(jobId, account = getCurrentUserHandle()) {
    if (account !== getCurrentUserHandle()) return;
    if (!jobId || observed.has(jobId)) {
        return;
    }
    let stopPreview;
    // A terminal snapshot can be read again while its readback is retried; the notice is raised once.
    let refusalRaised = false;
    let blockedRaised = false;
    let reasoningRaised = false;
    const stop = observeJob(jobId, {
        account,
        onSnapshot: async job => {
            if (!refusalRaised) refusalRaised = raiseReplyImageRefusal(job, account);
            if (!blockedRaised && TERMINAL.has(job.state) && (job.error?.code === 'GENERATION_BLOCKED' || job.result?.generationOutcome)) {
                blockedRaised = true;
                globalThis.toastr?.warning?.(generationBlockedNotice(Boolean(job.result?.generationOutcome), job.result?.generationOutcome));
            }
            if (!reasoningRaised && job.type === 'conversation.reply' && job.state === 'failed' && job.error?.code === 'UNSUPPORTED_REASONING_EFFORT') {
                reasoningRaised = true;
                globalThis.toastr?.error?.(job.error.message, 'Reply not sent');
            }
            if (TERMINAL.has(job.state)) {
                const quiet = refusalRaised || blockedRaised || reasoningRaised || !job.error || ['completed', 'cancelled'].includes(job.state);
                if (quiet) settleAwaited(jobId, account);
                else tellAwaitedFailure(job, account);
            }
            if (['conversation.reply', 'conversation.rewrite'].includes(job.type) && !TERMINAL.has(job.state) && !stopPreview) stopPreview = observeNativeConversationPreview(jobId, account);
            await readback(account);
            await reviewAssistantJobChildren(job, account);
        },
        // Drop the registry entry once polling really stops, so a retried job
        // that reuses the id (or a later resume) can be observed again.
        onStop: (reason) => {
            stopPreview?.();
            observed.delete(jobId);
            if (reason === 'missing') {
                settleAwaited(jobId, account);
                void readback(account).catch(() => {});
            }
        },
    });
    observed.set(jobId, { account, stop });
}

/**
 * Wait for one native job and read its saved result back. Resolves with the
 * final job, or null when this page stopped watching before it finished.
 */
export function waitForNativeConversationJob(jobId, account = getCurrentUserHandle()) {
    return new Promise(resolve => {
        observeJob(jobId, {
            account,
            onSnapshot: () => readback(account),
            onDone: job => resolve(job),
            onStop: reason => { if (reason !== 'done') resolve(null); },
        });
    });
}

export function stopNativeConversationObservation() {
    for (const { stop } of [...observed.values()]) {
        stop();
    }
    observed.clear();
}

export function isObservingConversationJob(jobId) {
    return observed.has(jobId);
}

/** Reattach to native roots accepted before the page loaded or on another tab. */
export async function resumeNativeConversationObservation() {
    const account = getCurrentUserHandle();
    for (const entry of [...observed.values()]) {
        if (entry.account !== account) entry.stop();
    }
    let jobs = [];
    try {
        jobs = await listJobs({ includeDismissed: false, account });
    } catch {
        return;
    }
    // A short background job can start and finish between two looks, so nothing ever observed it.
    if (!finishedBefore.has(account)) finishedBefore.set(account, new Set(jobs.filter(job => TERMINAL.has(job.state)).map(job => job.id)));
    for (const job of jobs) {
        if (!finishedBefore.get(account).has(job.id)) void noticeReasoningStepDowns(job.reasoningStepDowns);
        if (OBSERVED_ROOT_TYPES.has(job?.type) && !job.parentId && (!TERMINAL.has(job.state) || isAwaited(job.id, account))) observeNativeConversationJob(job.id, account);
    }
    await readback(account).catch(() => {});
}

/** Ask the server to cancel one job family; committed messages are preserved. */
export async function cancelNativeConversationJob(jobId) {
    const account = observed.get(jobId)?.account ?? getCurrentUserHandle();
    await cancelJob(jobId, { reason: 'Cancelled from Conversation Mode.', account });
    observed.get(jobId)?.stop();
}
