import { getJob, holdJobPruning, listJobs, updateJob } from '../jobs/store.js';
import { getConversationSettings, normalizeConversationSettings } from '../endpoints/conversation-generation.js';
import { normalizeConversationGroupRecord } from '../endpoints/conversation-groups.js';
import { ensureConversationStore, readUserSettingsWithStatus, saveConversationStore } from '../endpoints/conversation-store.js';
import { unScopeConversationStorageKey } from '../endpoints/conversation-utils.js';
import { getCharacterData } from '../endpoints/conversation-generation.js';
import { getSettingsVersion } from '../settings-version.js';
import { acceptConversationAutonomousReply, finalizeConversationSubmission, shownErrorText } from './conversation-jobs.js';
import { acceptConversationSummary, countNewMessages, eligibleMessages, finalizeConversationMaintenanceSubmission } from './conversation-maintenance.js';
import { finalizeConversationRewriteSubmission } from './conversation-rewrite.js';
import { finalizeConversationSelfieSubmission } from './conversation-selfie.js';
import { MEMORY_SUMMARY_INTERVAL_MESSAGES, MEMORY_SUMMARY_MIN_MESSAGES } from '../../public/scripts/neconyan-conversation/constants.js';
import { resolveConversationPartners } from './conversation-participants.js';
import { reconcileConversationAssistantTools } from './conversation-assistant-tools.js';
import { backfillConversationAutomaticAcceptances, wasConversationAutomaticOccurrenceAccepted } from './conversation-effects.js';
import { getConversationSummarySubmissionKey, REMINDER_RETRY_DELAY_MS, resolveAutomationActivity, selectConversationReminder, selectNextConversationThreadAutomation } from './conversation-auto-policy.js';

const DEFAULT_INTERVAL_MS = 1000;
const AUTO_SCAN_INTERVAL_MS = 30000;
const TERMINAL_STATES = new Set(['completed', 'cancelled', 'failed', 'interrupted', 'conflict']);
const normalizeGroup = group => normalizeConversationGroupRecord(group, normalizeConversationSettings);

/** Migrate before any listener or runner can accept work and prune old evidence. */
export async function migrateConversationAutomaticOwnership({ directoriesFor, owners }) {
    const ownerList = typeof owners === 'function' ? await owners() : owners;
    for (const owner of ownerList || []) {
        holdJobPruning(owner);
        try {
            const directories = directoriesFor(owner);
            const jobs = listJobs(directories, { owner, includeDismissed: true });
            await backfillConversationAutomaticAcceptances({ user: { profile: { handle: owner }, directories } }, jobs);
        } catch (error) {
            console.error('[Conversation] Could not migrate automatic ownership:', error?.message ?? error);
        }
    }
}

/** Decode a saved character slot key into its avatar and destination group. */
function splitThreadKey(localKey) {
    if (typeof localKey !== 'string' || !localKey) return null;
    if (!localKey.startsWith('group:')) return { avatar: localKey, groupId: '' };
    const rest = localKey.slice('group:'.length);
    const separator = rest.indexOf(':');
    if (separator === -1) return { avatar: rest, groupId: '' };
    return { avatar: rest.slice(separator + 1), groupId: rest.slice(0, separator) };
}

/** Every branch for a persona, with settings and partner records resolved. */
async function buildAutomationFrames(request, store, personaId, savedSettings, now) {
    const timeZone = store.automation?.timeZone || 'UTC';
    const characters = {};
    for (const [key, value] of Object.entries(store.characters || {})) {
        const local = unScopeConversationStorageKey(key, personaId);
        if (local !== null) characters[local] = value;
    }
    const frames = [];
    const branches = new Map();
    // A disabled thread can still own reminders, which need branch lookups to
    // be resolved; every other disabled thread can be skipped outright.
    const reminderThreads = new Set((Array.isArray(store.reminders) ? store.reminders : [])
        .map(reminder => `${reminder.avatar}\u001f${reminder.groupId || ''}`));
    for (const [key, characterStore] of Object.entries(store.characters || {})) {
        const local = unScopeConversationStorageKey(key, personaId);
        const split = splitThreadKey(local);
        if (!split || !characterStore) continue;
        const target = { avatar: split.avatar, groupId: split.groupId, personaId };
        const settings = getConversationSettings(request, store, target.avatar, target.groupId, {}, { personaId });
        if (settings.enabled === false && !reminderThreads.has(`${split.avatar}\u001f${split.groupId}`)) {
            // Disabled threads are never eligible for automation or summaries,
            // so their card images and partner lists are not worth reading.
            for (const [branchId, branch] of Object.entries(characterStore.branches || {})) {
                if (!branch || !Array.isArray(branch.messages)) continue;
                branches.set(`${split.avatar}\u001f${split.groupId}\u001f${branchId}`, { target: { ...target, branchId }, settings });
            }
            continue;
        }
        const group = target.groupId ? (store.groups || []).find(item => String(item.id) === String(target.groupId)) : null;
        let host;
        try { host = await getCharacterData(request, target.avatar, { allowOverride: false, requireExisting: true }); } catch { continue; }
        for (const [branchId, branch] of Object.entries(characterStore.branches || {})) {
            if (!branch || !Array.isArray(branch.messages)) continue;
            const branchTarget = { ...target, branchId };
            branches.set(`${split.avatar}\u001f${split.groupId}\u001f${branchId}`, { target: branchTarget, settings });
            if (branchId !== characterStore.activeBranchId) continue;
            const partners = await resolveConversationPartners(request, { settings: savedSettings, store, branch, group }, branchTarget, now, timeZone);
            frames.push({
                target: branchTarget, branch, settings, partners, hostName: host.name,
                userName: String(savedSettings.power_user?.personas?.[personaId] || savedSettings.name1 || 'User'),
                activity: resolveAutomationActivity(characters, branchTarget.avatar, personaId, store.runtimeStatusOverrides, now, timeZone),
            });
        }
    }
    frames.sort((a, b) => (Number(b.branch.updatedAt) || 0) - (Number(a.branch.updatedAt) || 0));
    return { characters, frames, branches };
}

/**
 * Close a Conversation family whose participants have all stopped. The root
 * records each participant's outcome; a failed participant never cancels a
 * healthy sibling, and an interrupted one needs an explicit retry.
 */
export function reconcileConversationJob(directories, job, { now } = {}) {
    if (!Number.isFinite(now) || now <= 0) now = Date.now();
    const children = (job.children || []).map(id => getJob(directories, id)).filter(Boolean);
    if (!children.length) return false;
    if (children.some(child => !TERMINAL_STATES.has(child.state))) return false;
    const participants = children.map(child => ({
        id: child.id, participant: child.intent?.participantKey || '',
        state: child.state, skipped: child.result?.skipped || null,
    }));
    let state = 'completed';
    if (job.cancellation?.requested) state = 'cancelled';
    else if (children.some(child => child.state === 'interrupted' || child.state === 'conflict')) state = 'interrupted';
    else if (children.some(child => child.state === 'failed')) state = 'failed';
    else if (children.some(child => child.state === 'cancelled')) state = 'cancelled';
    const blocked = children.find(child => child.error?.code === 'GENERATION_BLOCKED' || child.result?.generationOutcome);
    const stopped = blocked?.error?.code === 'GENERATION_BLOCKED' ? blocked
        : children.find(child => child.error?.code === 'UNSUPPORTED_REASONING_EFFORT');
    // The page watches only this root, so it keeps why a reply did not come, and whose. Nobody asked for a partner's chime,
    // and an automatic message raises no image notice.
    const failed = ['failed', 'interrupted'].includes(state)
        ? children.filter(child => child.error && child.state !== 'cancelled' && child.intent?.purpose !== 'chime'
            && !(job.intent?.mode === 'auto' && child.error.code === 'ROLEPLAY_IMAGE_INPUT')) : [];
    const reasons = new Set(failed.map(child => shownErrorText(directories, child.error)));
    // `speakers` names who did not reply, and marks the message as cleaned: the page shows no other.
    updateJob(directories, job.id, {
        ...(stopped ? { error: stopped.error } : failed.length ? { error: { ...failed[0].error,
            message: reasons.size === 1 ? [...reasons][0] : '', speakers: failed.map(child => child.config?.speakerName).filter(Boolean) } } : {}),
        state, stage: null, result: { participants, ...(blocked?.result?.generationOutcome ? { generationOutcome: blocked.result.generationOutcome } : {}) }, progress: { completed: children.length, total: children.length },
        finishedAt: now, recoverability: state === 'completed' ? 'terminal' : 'needs-retry',
    });
    return true;
}

/**
 * Close Conversation submission batches whose coalescing window has passed,
 * repair any paused job left behind by a crash, and finalise a family whose
 * participants have all finished. The runner only dispatches `queued` jobs, so
 * a paused job is invisible to it until it is finalised here.
 */
export async function runConversationWorkerTick({ directoriesFor, owners, now = Date.now() }) {
    const ownerList = typeof owners === 'function' ? await owners() : owners;
    if (!Array.isArray(ownerList)) return;
    for (const owner of ownerList) {
        let directories;
        try {
            directories = directoriesFor(owner);
        } catch {
            continue;
        }
        let jobs;
        try {
            jobs = listJobs(directories, { owner, includeDismissed: true });
        } catch {
            continue;
        }
        // Claim shared automatic replies in the order the runner starts batches.
        // Otherwise a newer batch can claim a chime while blocked by an older send.
        for (const job of jobs.sort((a, b) => a.createdAt - b.createdAt)) {
            if (!['conversation.reply', 'conversation.participant', 'conversation.summary', 'conversation.schedule', 'conversation.rewrite', 'conversation.selfie'].includes(job.type)) continue;
            try {
                if (job.type === 'conversation.participant' || job.type === 'conversation.reply' && job.children?.some(id => getJob(directories, id)?.type === 'media.assistant-tool')) {
                    reconcileConversationAssistantTools(directories, job);
                } else if (job.stage === 'preparing' && job.state === 'waiting' && !job.cancellation?.requested && !(Number(job.coalesce?.deadline) > now)) {
                    // A composer send cannot be finalised until the submitted
                    // message is saved. Autonomous jobs have no composer input.
                    if (job.intent?.mode === 'send' && job.inputDurable !== true) {
                        // The initial request body isn't in the job log. Allow its
                        // original submission to retry, but don't block automatic
                        // replies forever if that browser never comes back.
                        if (now - Number(job.coalesce?.deadline || job.createdAt) >= 60000) {
                            updateJob(directories, job.id, current => current.state === 'waiting'
                                && current.stage === 'preparing' && current.inputDurable !== true ? {
                                    state: 'failed', stage: null, finishedAt: now, recoverability: 'needs-retry',
                                    error: { code: 'CONVERSATION_INPUT_NOT_SAVED', message: 'The submitted message could not be saved.' },
                                } : {});
                        }
                        continue;
                    }
                    const scopedRequest = { user: { profile: { handle: owner }, directories } };
                    if (job.type === 'conversation.reply') await finalizeConversationSubmission(scopedRequest, job);
                    else if (job.type === 'conversation.rewrite') await finalizeConversationRewriteSubmission(scopedRequest, job);
                    else if (job.type === 'conversation.selfie') await finalizeConversationSelfieSubmission(scopedRequest, job);
                    else await finalizeConversationMaintenanceSubmission(scopedRequest, job);
                } else if (job.type === 'conversation.reply' && job.stage === 'children' && !job.result) {
                    // A cancelled root is terminal but still needs its aggregate.
                    reconcileConversationJob(directories, job, { now });
                }
            } catch (error) {
                console.error(`[Conversation] Could not reconcile job ${job.id}:`, error?.message ?? error);
            }
        }
    }
}

/**
 * Decide and accept at most one autonomous message per owner. Only owners that
 * switched native automation on are considered, and only when no Conversation
 * family is still open. A reminder is handled (or invalidated) before threads.
 */
export async function scanConversationAutonomy({ directoriesFor, owners, now = Date.now(), random = Math.random } = {}) {
    const ownerList = typeof owners === 'function' ? await owners() : owners;
    if (!Array.isArray(ownerList)) return { accepted: [], invalidated: [] };
    const accepted = [];
    const invalidated = [];
    for (const owner of ownerList) {
        let directories;
        try { directories = directoriesFor(owner); } catch { continue; }
        const request = { user: { profile: { handle: owner }, directories } };
        let jobs;
        try { jobs = listJobs(directories, { owner, includeDismissed: true }); } catch { continue; }
        try { await backfillConversationAutomaticAcceptances(request, jobs); } catch (error) {
            console.error('[Conversation] Could not preserve previous automatic ownership:', error?.message ?? error);
            continue;
        }
        const submitted = new Set(jobs.map(job => job.submissionKey).filter(Boolean));
        if (jobs.some(job => job.type === 'conversation.reply' && !TERMINAL_STATES.has(job.state))) continue;
        let saved;
        try { saved = readUserSettingsWithStatus(request); } catch { continue; }
        if (!saved.ok || !saved.data) continue;
        let store;
        try { store = ensureConversationStore(saved.data, normalizeGroup); } catch { continue; }
        if (store.automation?.mode !== 'server') continue;
        const taken = key => submitted.has(key) || wasConversationAutomaticOccurrenceAccepted(store, key);
        const timeZone = store.automation?.timeZone || 'UTC';
        const personaId = String(saved.data.user_avatar || '');
        const userStatus = String(store.userStatus || 'online');
        const { characters, frames, branches } = await buildAutomationFrames(request, store, personaId, saved.data, now);
        const byThread = new Map();
        for (const frame of frames) {
            const thread = `${frame.target.avatar}\u001f${frame.target.groupId}`;
            if (!byThread.has(thread)) byThread.set(thread, frame);
        }
        const targets = new Map();
        for (const reminder of store.reminders || []) {
            const fallback = byThread.get(`${reminder.avatar}\u001f${reminder.groupId || ''}`);
            const branchId = reminder.branchId || fallback?.target.branchId;
            if (!branchId) continue;
            const entry = branches.get(`${reminder.avatar}\u001f${reminder.groupId || ''}\u001f${branchId}`);
            if (entry) targets.set(reminder, { target: entry.target, settings: entry.settings });
        }
        const acceptOccurrence = async candidate => {
            try {
                const result = await acceptConversationAutonomousReply(request, { ...candidate, timeZone });
                if (result?.job) {
                    if (result.created) accepted.push(candidate.key);
                    return true;
                }
            } catch (error) {
                console.error('[Conversation] Could not accept automatic message:', error?.message ?? error);
            }
            return false;
        };
        let handled = false;
        if (userStatus !== 'offline') {
            const reminderOccurrence = selectConversationReminder({ reminders: store.reminders || [], targets, taken, personaId, now });
            if (reminderOccurrence?.action === 'invalidate' || reminderOccurrence?.action === 'skip') {
                const reminder = (store.reminders || []).find(item => item.id === reminderOccurrence.reminderId);
                if (reminder) {
                    if (reminderOccurrence.action === 'invalidate') {
                        reminder.invalidAt = now;
                        reminder.invalidReason = reminderOccurrence.reason;
                    } else {
                        reminder.fired = true;
                        reminder.skippedAt = now;
                    }
                    try {
                        const savedResult = await saveConversationStore(request, store, getSettingsVersion(saved.data), { trustedConversationEffects: true });
                        if (savedResult.ok) invalidated.push(reminder.id);
                    } catch (error) {
                        console.error(`[Conversation] Could not update reminder ${reminder.id}:`, error?.message ?? error);
                    }
                }
                continue;
            }
            if (reminderOccurrence?.target) {
                handled = await acceptOccurrence(reminderOccurrence);
                if (!handled) {
                    try {
                        const latest = readUserSettingsWithStatus(request);
                        if (latest.ok) {
                            const currentStore = ensureConversationStore(latest.data, normalizeGroup);
                            const reminder = (currentStore.reminders || []).find(item => item.id === reminderOccurrence.bookkeeping?.reminder?.id);
                            if (reminder && !wasConversationAutomaticOccurrenceAccepted(currentStore, reminderOccurrence.key)) {
                                reminder.retryAfter = now + REMINDER_RETRY_DELAY_MS;
                                await saveConversationStore(request, currentStore, getSettingsVersion(latest.data), { trustedConversationEffects: true });
                            }
                        }
                    } catch (error) {
                        console.error('[Conversation] Could not defer reminder:', error?.message ?? error);
                    }
                }
            }
            if (!handled) {
                for (const frame of frames) {
                    const candidate = selectNextConversationThreadAutomation({
                        settings: frame.settings, branch: frame.branch, target: frame.target, partners: frame.partners,
                        hostName: frame.hostName, userName: frame.userName,
                        characters, personaId, overrides: store.runtimeStatusOverrides || {}, userStatus, now, timeZone, random,
                        taken: key => taken(key) || Object.hasOwn(frame.branch.automationClaims || {}, key),
                    });
                    if (candidate && await acceptOccurrence(candidate)) {
                        handled = true;
                        break;
                    }
                }
            }
        }
        if (handled) continue;
        for (const frame of frames) {
            if (frame.settings.enabled === false) continue;
            const messages = eligibleMessages(frame.branch);
            const throughId = messages.at(-1)?.id;
            if (!throughId) continue;
            const submissionKey = getConversationSummarySubmissionKey(frame.target, throughId);
            if (taken(submissionKey)) continue;
            // The maintenance API applies these same gates. Checking them here keeps
            // its per-thread settings read off the sender for threads that cannot act.
            if (messages.length < MEMORY_SUMMARY_MIN_MESSAGES
                || countNewMessages(messages, frame.branch.memorySummaryThrough, frame.branch.memoryMessageCount) < MEMORY_SUMMARY_INTERVAL_MESSAGES) continue;
            try {
                const summary = await acceptConversationSummary(request, {
                    submissionKey,
                    target: frame.target,
                    acknowledgement: store.automation?.acknowledgement,
                }, { automatic: true });
                if (summary.created) {
                    accepted.push(summary.job?.id || throughId);
                    break;
                }
            } catch (error) {
                console.error('[Conversation] Could not accept automatic summary:', error?.message ?? error);
            }
        }
    }
    return { accepted, invalidated };
}

/** Start the reconciler. Returns a stop function. Overlapping ticks are skipped. */
export function startConversationWorker({ directoriesFor, owners, intervalMs = DEFAULT_INTERVAL_MS, autoIntervalMs = AUTO_SCAN_INTERVAL_MS, autonomy = true } = {}) {
    const list = async () => (typeof owners === 'function' ? await owners() : owners || []);
    let ticking = false;
    let lastScan = 0;
    const tick = async () => {
        if (ticking) return;
        ticking = true;
        try {
            const listNow = await list();
            await runConversationWorkerTick({ directoriesFor, owners: listNow, now: Date.now() });
            const now = Date.now();
            if (autonomy && now - lastScan >= autoIntervalMs) {
                lastScan = now;
                await scanConversationAutonomy({ directoriesFor, owners: listNow, now });
            }
        } catch (error) {
            console.error('[Conversation] Scan failed:', error);
        } finally {
            ticking = false;
        }
    };
    const timer = setInterval(tick, intervalMs);
    timer.unref();
    void tick();
    return () => clearInterval(timer);
}

export const testExports = { runConversationWorkerTick, reconcileConversationJob, scanConversationAutonomy };
