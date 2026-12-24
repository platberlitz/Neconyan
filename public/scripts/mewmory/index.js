import {
    characters, chat, chat_metadata, flushPendingChatSaves, getChat, getChatGeneration, getCurrentChatId,
    getRequestHeaders, saveChatConditional, saveMetadata, this_chid,
} from '../../script.js';
import { Popup, POPUP_RESULT, POPUP_TYPE } from '../popup.js';
import { getGroupChat, selected_group } from '../group-chats.js';
import { getRoleplaySourceId, roleplayAccountStamp } from '../roleplay-save-chain.js';
import { eventSource, event_types } from '../events.js';
import { getFriendlyTokenizerName } from '../tokenizers.js';
import { overflowFingerprint, overflowPlan, visibleMessageIndices } from './overflow-policy.js';
import { messageHistoryPlan } from './history-policy.js';
import { flushMewmoryConfigAutosave, mewmoryConfigAutosave } from './config-autosave.js';
import { conversationState } from '../neconyan-conversation/state.js';
import { cancelJob } from '../jobs.js';
import { escapeHtml, uuidv4 } from '../utils.js';
import { getPreparedMewmoryContext, setPreparedMewmoryContext } from '../extensions/in-chat-agents/agent-context-macros.js';
import { isAgentWorkPending, waitForAgentWorkIdle } from '../extensions/in-chat-agents/agent-work-state.js';
import { getCurrentLocale, t, translate } from '../i18n.js';
import { formatInterfaceCount, formatLocaleSlots } from '../localization-format.js';
import { uiText } from '../ui-text.js';
import { getGroupPromptViewers, hasRestrictedGroupHistory } from '../group-chat-visibility.js';
import { MEWMORY_CATCH_UP_TIMEOUT_MS, observeMewmoryCatchUp } from './catch-up.js';
import { decorateMessages, MEWMORY_OFF_RECORD_KEY, putBackOnRecord, recallSummary, stampMessage } from './in-chat.js';
import { getStandaloneChat } from '../standalone-chat-source.js';
import { mewmoryReason } from './shown-reason.js';

const countCaption = (sense, count, ...values) => formatInterfaceCount(sense, count, { translate, getCurrentLocale }, ...values);

export const mewmory = {
    config: null, view: null, stories: [], spend: null, error: '', loading: false, busy: false, backfilling: false, preparing: false,
    focusMessage: null, focusRecord: null,
};
/** Written when the settings panel saves, so another tab refreshes its cached config without a reply-time request. */
export const MEWMORY_CONFIG_CHANGED_KEY = 'neconyan.mewmory.config.changed';
const NEW_CHAT_MARK = 'mewmory_new_chat';
let initialized = false;
let timer;
let updateSequence = 0;
let viewKey = '';
let selectionVersion = 0;
let refreshVersion = 0;
let latestRefresh;
let activeRefresh = null;
let pendingEnable;
let autoHiding = false;
/** Neconyan: the automatic-hiding failure last shown for a chat, so a reply does not repeat it. */
let shownAutoHideFailure = null;
let restoringVisibility = false;
let pendingDisable = null;
let lastRecall = null;
/** The chat whose update request is still on its way to the server. */
let updating = '';
/** What stopped the last press in a chat. Reading the chat again does not answer it, so the message stays until something does. */
let refusedPress = null;
let decorateFrame = 0;
/** Neconyan: the set of held reviews this page has shown, and the chat a reply carried held messages into before its read. */
let shownReviewKey = '';
let reviewReadPending = '';
let showingReview = false;
let reviewReading = null;
let reviewRetry = 0;
let reviewWarned = '';
/** How many answers in a row still reported held messages hidden, and the review set they belonged to. */
let reviewStillHidden = 0;
let reviewStillHiddenKey = '';
/** Settles once automatic hiding's own save and reload of the chat have ended; null when none is running. */
let hideWrite = null;

export function getMewmoryLocator() {
    if (conversationState.conversationWorkspaceOpen) return null;
    const chat = getCurrentChatId();
    const avatar = characters[this_chid]?.avatar;
    const story = getStandaloneChat();
    if (!selected_group && !avatar && story && story.id === chat) {
        // A damaged story opens as a copy that cannot be saved, so its memories stay as they are.
        return story.readOnly || story.gone ? null : { chat: story.id, avatar: '', group: false, standalone: true };
    }
    if (!chat || (!selected_group && !avatar)) return null;
    return { chat: String(chat), avatar: selected_group ? '' : avatar, group: Boolean(selected_group) };
}

const key = locator => JSON.stringify(locator);
/** A blank story keeps every passage where the writer put it, so Mewmory never hides or shows passages there. */
const neverHides = () => Boolean(getMewmoryLocator()?.standalone);
export const getMewmoryScope = () => key([getMewmoryLocator(), getChatGeneration(), selectionVersion]);

/** What the rail and the panel header draw, so a refresh that changes none of it stays silent. */
function mewmoryDisplaySignature() {
    return JSON.stringify([
        mewmory.error, mewmory.loading, mewmory.busy, mewmory.preparing, mewmory.backfilling,
        mewmory.view?.revision ?? null, mewmory.view?.enabled ?? null, mewmory.view?.health?.pendingReview ?? 0,
        mewmory.config?.revision ?? null, mewmory.stories?.length ?? null, mewmory.spend ?? null,
    ]);
}

export function reviewCountLabel(count) {
    return countCaption('mewmory_details_review', count);
}

export function notifyMewmory() {
    window.dispatchEvent(new CustomEvent('mewmory:updated'));
    const review = !mewmory.error && !mewmory.loading && !mewmory.busy && !mewmory.preparing && mewmory.view?.enabled && mewmory.view.health?.pendingReview
        ? reviewCountLabel(mewmory.view.health.pendingReview) : '';
    const state = review || (mewmory.error ? 'Needs attention' : mewmory.loading ? 'Loading' : mewmory.busy || mewmory.preparing ? 'Updating memories'
        : mewmory.view?.enabled ? mewmory.view?.health?.pending ? 'Messages waiting for a memory update' : 'Up to date' : 'Off');
    // The review count is a finished caption already.
    const label = t`Mewmory: ${review || translate(state)}`;
    for (const button of document.querySelectorAll('[data-neconyan-route="mewmory"], [data-sb-tab="mewmory"]')) {
        button.dataset.mewmoryStatus = state;
        button.title = label;
        button.setAttribute('aria-label', label);
        const icon = button.querySelector('i');
        icon?.classList.toggle('fa-brain', !mewmory.error);
        icon?.classList.toggle('fa-triangle-exclamation', Boolean(mewmory.error));
    }
}

export function refuseMewmoryPress(error) {
    refusedPress = { scope: getMewmoryScope(), message: error.message, mark: processingMark() };
    mewmory.error = error.message;
}

export function clearMewmoryPress() {
    refusedPress = null;
    mewmory.error = '';
}

/** A press that failed is answered by the next press, another chat or a newer memory update. */
function standingRefusal() {
    if (refusedPress && (refusedPress.scope !== getMewmoryScope() || refusedPress.mark !== processingMark())) refusedPress = null;
    return refusedPress?.message || '';
}

const READ_ONLY_MEWMORY_ROUTES = new Set(['config/get', 'inspect', 'source/get', 'validate', 'tokens', 'search', 'export', 'record/history', 'duplicates', 'message', 'estimate', 'export/markdown', 'lore', 'story', 'character', 'ask', 'conflicts', 'shared']);

/** Mutations may change what the next inspect returns, so an older result is no longer joinable. */
function invalidateMewmoryRefresh() {
    activeRefresh = null;
}

export async function requestMewmory(route, data = {}, { signal, scope = getMewmoryScope() } = {}) {
    const invalidates = !READ_ONLY_MEWMORY_ROUTES.has(route);
    try {
        if (scope !== getMewmoryScope()) throw new Error(uiText('The active chat changed.'));
        if (route === 'recall' || route === 'index') data = { background: true, submissionKey: uuidv4(), ...data };
        const response = await fetch('/api/mewmory/' + route, {
            method: 'POST', headers: getRequestHeaders(), signal,
            body: JSON.stringify({ locator: getMewmoryLocator(), ...data }),
        });
        const result = await response.json().catch(() => ({}));
        if (scope !== getMewmoryScope()) throw new Error(uiText('The active chat changed.'));
        if (!response.ok) throw Object.assign(new Error(result.error || uiText('Mewmory could not reach the server. Check your connection and try again.')), { status: response.status });
        if (result.job || (result.health?.pendingReviews || []).some(item => item.status === 'running')) scheduleUpdate();
        return result;
    } finally {
        if (invalidates && scope === getMewmoryScope()) invalidateMewmoryRefresh();
    }
}

function refreshFilterKey(value) {
    if (Array.isArray(value)) return '[' + value.map(refreshFilterKey).join(',') + ']';
    if (value && typeof value === 'object') {
        return '{' + Object.keys(value).sort().map(name => JSON.stringify(name) + ':' + refreshFilterKey(value[name])).join(',') + '}';
    }
    return JSON.stringify(value) ?? 'undefined';
}

function currentAccountKey() {
    try {
        const account = roleplayAccountStamp().account;
        return JSON.stringify([account?.accountId || '', account?.dataEpoch ?? 0]);
    } catch {
        return '';
    }
}

/**
 * Coalesces only identical refreshes that are still in flight. A signal-bearing
 * refresh is never joined, because its caller alone may abort it. Callers that
 * know the server changed pass `force`, and mutation requests invalidate the
 * active entry so a pre-mutation inspection is never reused.
 */
export function refreshMewmory(filters = mewmory.filters || {}, options = {}) {
    const scope = getMewmoryScope();
    const signal = options.signal;
    const key = JSON.stringify([scope, currentAccountKey(), refreshFilterKey(filters)]);
    if (!options.force && activeRefresh?.key === key && activeRefresh.signal === signal) {
        mewmory.filters = filters;
        return activeRefresh.promise;
    }
    const pending = refreshCurrentChat(filters, options).then(view => scope === getMewmoryScope() && latestRefresh !== pending ? latestRefresh : view);
    latestRefresh = pending;
    const entry = { key, signal, promise: pending };
    activeRefresh = entry;
    void pending.finally(() => {
        if (activeRefresh === entry) activeRefresh = null;
    }).catch(() => {});
    return pending;
}

async function refreshCurrentChat(filters, { signal }) {
    mewmory.filters = filters;
    const locator = getMewmoryLocator();
    const currentKey = getMewmoryScope();
    const version = ++refreshVersion;
    const current = () => currentKey === getMewmoryScope() && version === refreshVersion;
    // A background refresh of the chat already on screen updates the badge and the
    // header. It should not flash the panel back to its loading state to do it.
    const quiet = viewKey === currentKey && Boolean(mewmory.view);
    if (viewKey !== currentKey) {
        mewmory.view = null;
        mewmory.error = '';
        viewKey = currentKey;
    }
    const before = mewmoryDisplaySignature();
    if (!quiet) {
        mewmory.loading = Boolean(locator);
        notifyMewmory();
    }
    try {
        const [config, view] = await Promise.all([
            requestMewmory('config/get', {}, { signal, scope: currentKey }),
            locator ? requestMewmory('inspect', { locator, ...filters }, { signal, scope: currentKey }) : null,
        ]);
        if (!current()) return null;
        if (!mewmory.config || config.config.revision >= mewmory.config.revision) mewmory.config = config.config;
        mewmory.stories = config.stories;
        mewmory.spend = config.spend ?? null;
        if (!view || !mewmory.view || view.revision >= mewmory.view.revision) mewmory.view = view;
        mewmory.error = standingRefusal();
        return view;
    } catch (error) {
        if (current()) mewmory.error = error.message;
        return null;
    } finally {
        if (current()) {
            mewmory.loading = false;
            const processing = mewmory.view?.health?.processing;
            mewmory.busy = updating === currentKey || processing?.status === 'running' || Boolean(mewmory.view?.operations?.some(job => ['queued', 'running'].includes(job.state)));
            mewmory.backfilling = Boolean(processing?.status === 'running' && processing.all);
            if (processing?.status === 'failed') mewmory.error = processing.error;
            const operation = mewmory.view?.operations?.[0];
            if (['failed', 'interrupted'].includes(operation?.state)) mewmory.error = operation.error?.message || 'Memory processing needs attention.';
            if (!quiet || mewmoryDisplaySignature() !== before) notifyMewmory();
            if (mewmory.busy) scheduleUpdate(1500, 15000, { following: true });
            void showHeldForReview(currentKey);
        }
    }
}

export async function changeMewmory(route, data = {}, { scope = getMewmoryScope(), signal } = {}) {
    const locator = getMewmoryLocator();
    const disabling = route === 'enabled' && data.enabled === false && !locator?.standalone;
    let request = { locator, revision: mewmory.view?.revision, ...data };
    if (disabling) {
        if (!await flushPendingChatSaves({ silent: true })) throw new Error(uiText('This chat has unsaved changes. Save it before turning off Mewmory.'));
        if (scope !== getMewmoryScope()) throw new Error(uiText('The active chat changed.'));
        if (!pendingDisable || pendingDisable.scope !== scope) pendingDisable = {
            scope, operationKey: uuidv4(), branchId: mewmory.view?.branchId, account: roleplayAccountStamp().account,
            sourceInstanceId: getRoleplaySourceId(locator),
        };
        if (!pendingDisable.sourceInstanceId) throw new Error(uiText('Reload this chat before turning off Mewmory.'));
        request = { ...request, ...pendingDisable };
        delete request.scope;
        restoringVisibility = true;
    }
    let result;
    try {
        try {
            result = await requestMewmory(route, request, { scope, signal });
        } catch (error) {
            // The server takes in new messages before it switches, so a page that has not seen them yet is one step behind.
            // The writer's choice does not depend on them: read the chat again and repeat it once.
            if (route !== 'enabled' || disabling || Object.hasOwn(data, 'revision') || error?.status !== 409) throw error;
            const view = await refreshMewmory(mewmory.filters, { force: true });
            if (!view || scope !== getMewmoryScope()) throw error;
            result = view.enabled === data.enabled ? view
                : await requestMewmory(route, { ...request, revision: view.revision }, { scope, signal });
        }
    } catch (error) {
        if (disabling && scope === getMewmoryScope()) await refreshMewmory();
        throw error;
    } finally {
        if (disabling) restoringVisibility = false;
    }
    if (scope === getMewmoryScope()) {
        if (result.locator && (!mewmory.view || result.revision >= mewmory.view.revision)) mewmory.view = result;
        if (result.config && (!mewmory.config || result.config.revision >= mewmory.config.revision)) mewmory.config = result.config;
        mewmory.error = '';
        notifyMewmory();
    }
    if (disabling && scope === getMewmoryScope()) {
        pendingDisable = null;
        await refreshRestoredChat(locator, result.visibilityRestore?.instanceId);
    }
    return result;
}

/** Reload the saved result without navigating through a path that saves the old buffer. */
async function refreshRestoredChat(locator, instanceId = '') {
    const stamp = roleplayAccountStamp();
    const version = selectionVersion;
    const generation = getChatGeneration();
    const group = selected_group;
    // Both direct readers emit CHAT_CHANGED once after replacing the saved chat.
    const current = () => (selectionVersion === version || selectionVersion === version + 1) && getChatGeneration() === generation + 1
        && key(getMewmoryLocator()) === key(locator) && roleplayAccountStamp() === stamp;
    const options = { navigationGuard: current, expectedSourceId: instanceId || '', switchMenu: false };
    const loaded = locator.group
        ? await getGroupChat(group, true, { ...options, readOnlyRoute: true })
        : await getChat({ ...options, exactChat: locator.chat });
    if (loaded === false || !current()) throw new Error(uiText('Messages were restored, but this chat could not be refreshed. Reload it to see them.'));
    await refreshMewmory(undefined, { force: true });
}

export async function retryMewmoryVisibilityRestore() {
    const scope = getMewmoryScope();
    const locator = getMewmoryLocator();
    if (!locator) throw new Error(uiText('Open the chat whose messages need restoring.'));
    if (!await flushPendingChatSaves({ silent: true })) throw new Error(uiText('This chat has unsaved changes. Save it before retrying.'));
    restoringVisibility = true;
    try {
        const result = await requestMewmory('visibility/restore', { locator }, { scope });
        if (result.visibilityRestore?.status !== 'complete') throw new Error(uiText('Mewmory could not finish restoring messages. Try again.'));
        pendingDisable = null;
        await refreshRestoredChat(locator, result.visibilityRestore?.instanceId);
        return true;
    } finally {
        restoringVisibility = false;
    }
}

const REVIEW_RETRY_MS = 1500;
const REVIEW_FAILED_RETRY_MS = 15000;
const generatingReply = () => globalThis.document?.body?.dataset?.generating !== undefined;
/** Messages Mewmory hid on this page, which a held review may need to show again. */
const holdsMewmoryHidden = () => chat.some(message => message?.is_system === true && message.extra?.mewmoryKeepHidden === true);
const heldReviewKey = (scope, view) => JSON.stringify([scope, (view?.health?.pendingReviews || []).map(item => item.id).sort()]);
/** Whether a row of the server's answer is a message this page still hides. */
const hidesHere = row => (row.key.id === undefined ? chat[row.index]
    : chat.find(message => message?.mewmory_id === row.key.id))?.is_system === true;
/**
 * Synchronous, so a reply waits only when it may need held messages this page has not heard about yet. Automatic hiding
 * does not stop it: while hiding waits for Agents or counts it writes nothing, and its own save and reload are waited for.
 */
const mayShowHeldBeforeReply = () => Boolean(currentView()?.enabled) && holdsMewmoryHidden()
    && chat.at(-1)?.extra?.mewmoryKeepHidden !== true && !restoringVisibility && !neverHides();

function resetReviewHoldBackoff() {
    if (reviewRetry) {
        window.clearTimeout(reviewRetry);
        reviewRetry = 0;
    }
    reviewStillHidden = 0;
    reviewStillHiddenKey = '';
}

function retryHeldReview(scope, delay = REVIEW_RETRY_MS) {
    if (reviewRetry || scope !== getMewmoryScope()) return;
    reviewRetry = window.setTimeout(() => {
        reviewRetry = 0;
        if (scope === getMewmoryScope()) void showHeldForReview(scope);
    }, delay);
}

/**
 * When Mewmory holds a detail for review, the messages it hid for that passage come back only when an open page asks.
 * This page asks the server to show them, takes the change into its open chat and then reads the saved chat. It makes no
 * save of its own: a save sends the whole chat, and a page behind the file would get the integrity popup. A save still
 * pending meets the newer file later, and the server's write is merged into it. Before a reply it only takes the change
 * in; the read waits until the reply has ended. Anything in the way waits for a retry. It shows no notices.
 */
async function showHeldForReview(scope = getMewmoryScope(), { beforeReply = false, signal } = {}) {
    const view = currentView();
    const locator = getMewmoryLocator();
    if (!locator || locator.standalone || scope !== getMewmoryScope() || !view?.enabled) return false;
    const key = heldReviewKey(scope, view);
    if (!beforeReply) {
        const wanted = reviewReadPending === scope || (view.health?.pendingReview > 0 && key !== shownReviewKey && holdsMewmoryHidden());
        if (!wanted || showingReview || globalThis.document?.visibilityState === 'hidden') return false;
        if (autoHiding || restoringVisibility || generatingReply()) {
            retryHeldReview(scope);
            return false;
        }
        showingReview = true;
    }
    let watch = null;
    try {
        const core = await import('../../script.js');
        // A feature holding a copy of the chat may put it back, so nothing may change the chat under it.
        watch = core.watchServerWriteHolds();
        if (!watch) {
            if (!beforeReply) retryHeldReview(scope);
            return false;
        }
        const stopped = () => scope !== getMewmoryScope() || watch.signal.aborted;
        if (!beforeReply) {
            // The read redraws messages Agents may still be working on; wait for them as automatic hiding does.
            while (isAgentWorkPending()) {
                if (!await waitForAgentWorkIdle({ isCancelled: stopped })) break;
            }
            if (stopped() || generatingReply()) {
                if (scope === getMewmoryScope()) retryHeldReview(scope);
                return false;
            }
        }
        const { write, shown, hidden } = await requestMewmory('review/show', { locator }, { scope, signal });
        if (stopped()) throw new Error(uiText('The chat changed before held messages could be shown.'));
        // Only the messages this page still hides are carried: a browser reply refuses a write that touches its last
        // message, and the answer names every held message the file shows. Without a write (a repeated message id)
        // the page reads the chat instead.
        const mine = write && { ...write, rows: write.rows.filter(hidesHere) };
        const needed = shown > 0 && (!mine || mine.rows.length > 0);
        const carried = Boolean(mine?.rows.length) && core.carryServerWrites([mine]);
        // From here the read is owed until it has succeeded, even once nothing is hidden on this page any more.
        if (needed) reviewReadPending = scope;
        if (beforeReply || generatingReply()) {
            // A reply is being put together, so the chat is not read now. The read follows once it has ended.
            if (!beforeReply) retryHeldReview(scope);
            return carried;
        }
        if (reviewReadPending === scope) {
            reviewReading = core.refreshCurrentChatFromSaved({ signal: watch.signal });
            try {
                await reviewReading;
            } finally {
                reviewReading = null;
            }
        }
        if (scope !== getMewmoryScope()) return false;
        reviewReadPending = '';
        // Another chat write was still settling, so some held messages are hidden still; the next ask shows them. An
        // answer that keeps saying so is asked about again ever more slowly, up to every 15 s.
        if (reviewStillHiddenKey !== key) {
            resetReviewHoldBackoff();
            reviewStillHiddenKey = key;
        }
        if (hidden > 0) {
            retryHeldReview(scope, Math.min(REVIEW_RETRY_MS * 2 ** reviewStillHidden++, REVIEW_FAILED_RETRY_MS));
            return false;
        }
        resetReviewHoldBackoff();
        if (view.health?.pendingReview > 0) shownReviewKey = key;
        return true;
    } catch (error) {
        if (!beforeReply && scope === getMewmoryScope()) {
            if (reviewWarned !== key && !watch?.signal.aborted) {
                console.warn('[Mewmory] Messages held for review will be shown on a later try:', error?.message || error);
                reviewWarned = key;
            }
            retryHeldReview(scope, watch?.signal.aborted ? REVIEW_RETRY_MS : REVIEW_FAILED_RETRY_MS);
        }
        return false;
    } finally {
        watch?.done();
        if (!beforeReply) showingReview = false;
    }
}

export async function stopMewmoryBackfill() {
    const scope = getMewmoryScope();
    try {
        await Promise.all((mewmory.view?.operations || []).filter(job => ['queued', 'running'].includes(job.state)).map(job => cancelJob(job.id)));
        await requestMewmory('process/cancel', {}, { scope });
        if (scope === getMewmoryScope()) await refreshMewmory();
    } catch (error) {
        if (scope === getMewmoryScope()) {
            refuseMewmoryPress(error);
            notifyMewmory();
        }
    }
}

function currentHidingPolicy() {
    return JSON.stringify([mewmory.config?.autoHideTokens, mewmory.config?.writerTokenizer,
        getFriendlyTokenizerName(), Boolean(mewmory.config?.autoHide), Boolean(mewmory.view?.enabled),
        mewmory.view?.lastDisableId || '', mewmory.config?.historyMode, mewmory.config?.excludeHistory,
        mewmory.config?.recentMessages, mewmory.config?.historyBatchMessages]);
}

function currentChatSnapshot() {
    return { scope: getMewmoryScope(), messages: chat.slice(), fingerprint: overflowFingerprint(chat),
        policy: currentHidingPolicy(), lastDisableId: mewmory.view?.lastDisableId || '' };
}

function isSameChatSnapshot(snapshot) {
    return Boolean(snapshot) && snapshot.scope === getMewmoryScope()
        && snapshot.policy === currentHidingPolicy()
        && snapshot.messages.length === chat.length
        && snapshot.fingerprint === overflowFingerprint(chat)
        && snapshot.messages.every((message, index) => chat[index] === message);
}

async function countMessages(texts, scope) {
    if (!texts.length) return [];
    const result = await requestMewmory('tokens', { texts, tokenizer: getFriendlyTokenizerName() }, { scope });
    if (!Array.isArray(result?.counts) || result.counts.length !== texts.length
        || result.counts.some(count => !Number.isFinite(count) || count < 0)) {
        throw new Error(uiText('Mewmory could not count this chat with your writer tokenizer. Check Token counter for replies in Mewmory settings, then try again.'));
    }
    return result.counts;
}

const OVERFLOW_COUNT_ATTEMPTS = 3;

/**
 * Counts the chat with the Mewmory writer tokenizer. Agents, trackers and reply
 * readback often touch the chat while the count runs, so a count that went
 * stale is redone against the current chat. `changed` reports that the chat
 * kept changing on every attempt, that a hiding setting changed, or that
 * another chat became active; such a plan is never applied.
 */
async function getOverflowPlan(limit, scope = getMewmoryScope()) {
    let snapshot = currentChatSnapshot();
    if (!(limit > 0)) return { limit, indices: [], snapshot, changed: false };
    const policy = snapshot.policy;
    for (let attempt = 0; attempt < OVERFLOW_COUNT_ATTEMPTS; attempt++) {
        if (scope !== getMewmoryScope() || policy !== currentHidingPolicy()) break;
        snapshot = currentChatSnapshot();
        const visible = visibleMessageIndices(snapshot.messages);
        const counts = await countMessages(visible.map(index => String(snapshot.messages[index]?.mes ?? '')), scope);
        if (scope === getMewmoryScope() && isSameChatSnapshot(snapshot)) {
            return { ...overflowPlan(snapshot.messages, limit, counts),
                totalTokens: counts.reduce((total, count) => total + count, 0), snapshot, changed: false };
        }
    }
    return { limit, indices: [], snapshot, changed: true };
}

/**
 * Older visible messages to hide because the visible history reached Mewmory's
 * saved hiding trigger. The latest AI reply and anything after it always stay;
 * hidden messages are skipped and count for nothing.
 */
export async function getOverflowMessages(limit = mewmory.config?.autoHideTokens) {
    const plan = await getOverflowPlan(limit);
    return { limit: plan.limit, indices: plan.changed ? [] : plan.indices };
}

async function hideMessages(indices, snapshot, scope, automatic = false) {
    if (!indices.length || scope !== getMewmoryScope() || !isSameChatSnapshot(snapshot)) return 0;
    return hideMessageWindow(scope, automatic, snapshot.lastDisableId);
}

function viewForCurrentChat(locator = getMewmoryLocator()) {
    if (!mewmory.view || !locator) return null;
    return JSON.stringify(mewmory.view.locator) === JSON.stringify(locator) ? mewmory.view : null;
}

/** Visible messages the protected save may hide, matching the server's own filter. */
function visibleChatMessages() {
    return visibleMessageIndices(chat).filter(index => !chat[index]?.extra?.nn_generation_failed);
}

/**
 * The optimistic message-count plan: every visible message is assumed to be
 * remembered. This is only a necessary condition before asking the server to
 * hide; the protected save still keeps anything it has not finished reading.
 */
function plannedMessageHiding() {
    return messageHistoryPlan(visibleChatMessages(), mewmory.config?.recentMessages ?? 10,
        mewmory.config?.historyBatchMessages ?? 5, () => true);
}

/** Both policies delegate the decision to the protected server save. */
async function hideMessageWindow(scope, automatic = false, lastDisableId = mewmory.view?.lastDisableId || '') {
    const locator = getMewmoryLocator();
    if (!locator || locator.standalone || scope !== getMewmoryScope() || restoringVisibility) return 0;
    const before = chat.map(message => ({ isSystem: Boolean(message.is_system), id: message.mewmory_id,
        date: message.send_date, name: message.name, user: message.is_user }));
    let saveResult;
    // Neconyan: a reply that starts while this save and reload run waits for them before it asks for held messages.
    let finish;
    const writing = new Promise(resolve => { finish = resolve; });
    hideWrite = writing;
    try {
        const saved = await saveChatConditional({
            mewmoryHidePolicy: { type: automatic ? 'automatic' : 'manual', lastDisableId },
            skipUnchanged: false, throwOnError: true,
            onMewmoryHideSaved: result => { saveResult = result; },
        });
        if (!saved || scope !== getMewmoryScope()) return 0;
        // Only an explicit unchanged response proves there is nothing to reload; an
        // older server that does not report `changed` keeps the safe reload.
        if (saveResult?.roleplay?.changed === false) return 0;
        await refreshRestoredChat(locator);
    } finally {
        if (hideWrite === writing) hideWrite = null;
        finish();
    }
    return chat.reduce((total, message, index) => {
        const prior = before[index];
        return total + Number(Boolean(prior && !prior.isSystem && message.is_system && message.extra?.mewmoryKeepHidden
            && prior.id === message.mewmory_id && prior.date === message.send_date
            && prior.name === message.name && prior.user === message.is_user));
    }, 0);
}

function hiddenNotice(hidden, waiting) {
    return [countCaption('mewmory_hid', hidden), waiting > 0 ? countCaption('mewmory_still_visible', waiting) : ''].filter(Boolean).join(' ');
}

export async function hideOverflowMessages({ limit } = {}) {
    const scope = getMewmoryScope();
    const locator = getMewmoryLocator();
    if (!locator || locator.standalone) return 0;
    let view = viewForCurrentChat(locator);
    if (!view) {
        await refreshMewmory(undefined, { force: true });
        if (scope !== getMewmoryScope()) return 0;
        view = viewForCurrentChat(locator);
    }
    if (!view) {
        toastr.error(mewmory.error ? mewmoryReason(mewmory.error) : 'Mewmory could not read this chat. Try again.');
        return 0;
    }
    if (!view.enabled) {
        toastr.info('Mewmory is off for this chat. Turn on Use Mewmory in this chat before hiding older messages.');
        return 0;
    }
    const flushed = await flushMewmoryConfigAutosave();
    if (scope !== getMewmoryScope()) return 0;
    if (!flushed.ok) {
        toastr.error(formatLocaleSlots(translate('Mewmory settings could not be saved before hiding old messages: ${0}', 'scoped.mewmory.manual_hide_settings_error'),
            flushed.error ? mewmoryReason(flushed.error) : translate('the settings in the Mewmory panel are incomplete.')));
        return 0;
    }
    if (!mewmory.config) {
        await refreshMewmory(undefined, { force: true });
        if (scope !== getMewmoryScope()) return 0;
        if (!mewmory.config) {
            toastr.error(mewmory.error ? mewmoryReason(mewmory.error) : 'Mewmory settings could not be read. Try again.');
            return 0;
        }
    }
    if (mewmory.config.historyMode === 'messages') {
        if (!mewmory.config.excludeHistory) {
            toastr.info('Turn on Replace older chat with Mewmory context before hiding them.');
            return 0;
        }
        const plan = plannedMessageHiding();
        if (!plan.excluded.length) {
            toastr.info('This chat is still inside the recent-message window, so nothing needed hiding.');
            return 0;
        }
        const chatKey = key(getMewmoryLocator());
        const hidden = await hideMessageWindow(scope);
        if (chatKey !== key(getMewmoryLocator())) return 0;
        const waiting = plan.excluded.length - hidden;
        if (hidden) {
            toastr.success(hiddenNotice(hidden, waiting));
        } else {
            toastr.info('Nothing was hidden yet: Mewmory has not finished reading the older messages. They stay visible until it has.');
        }
        return hidden;
    }
    const value = limit ?? mewmory.config?.autoHideTokens;
    if (!(value > 0)) {
        toastr.error('Set Hide older messages at this chat size, tokens in Mewmory settings before hiding old messages.');
        return 0;
    }
    const plan = await getOverflowPlan(value, scope);
    if (plan.changed) {
        toastr.warning('The chat or hiding settings changed while Mewmory counted, so nothing was hidden.');
        return 0;
    }
    if (!plan.indices.length) {
        toastr.info(plan.totalTokens >= value
            ? 'This chat reached the hiding trigger, but no older messages can be hidden safely. The latest reply and messages after it stay visible.'
            : t`The visible history of this chat has not reached your Mewmory hiding trigger of ${value.toLocaleString()} tokens yet, so nothing needs hiding.`);
        return 0;
    }
    const confirmation = [
        formatLocaleSlots(translate('This chat reached your Mewmory hiding trigger of ${0} tokens.', 'scoped.mewmory.hide_trigger'), value.toLocaleString()),
        formatLocaleSlots(plan.indices.length === 1
            ? translate('Hide the ${0} older visible message in one go?', 'scoped.mewmory.confirm_hide_one')
            : translate('Hide the ${0} older visible messages in one go?', 'scoped.mewmory.confirm_hide_many'), plan.indices.length),
        translate('The latest reply and any messages after it stay visible, and counting starts again from what remains.'),
        mewmory.config?.roles?.extractor?.enabled
            ? translate('Messages Mewmory has not finished reading stay visible until it has, so nothing drops out of its memory.') : '',
        translate('You can unhide messages any time with the eye button on a message.'),
    ].filter(Boolean).join(' ');
    const answer = await new Popup(`<span data-i18n-ignore>${escapeHtml(confirmation)}</span>`, POPUP_TYPE.CONFIRM).show();
    if (answer !== POPUP_RESULT.AFFIRMATIVE) return 0;
    const again = await getOverflowPlan(value, scope);
    if (again.changed || again.snapshot.policy !== plan.snapshot.policy
        || JSON.stringify(again.indices) !== JSON.stringify(plan.indices)) {
        toastr.warning('The chat or hiding settings changed while the question was open, so nothing was hidden.');
        return 0;
    }
    const chatKey = key(getMewmoryLocator());
    const hidden = await hideMessages(again.indices, again.snapshot, scope);
    const waiting = again.indices.length - hidden;
    if (hidden) {
        toastr.success(hiddenNotice(hidden, waiting));
    } else if (chatKey === key(getMewmoryLocator())) {
        // Reloading the saved chat starts a new chat generation, so compare the chat itself.
        toastr.info('Nothing was hidden yet: Mewmory has not finished reading the older messages. They stay visible until it has.');
    }
    return hidden;
}

/**
 * After a reply, hides older messages once the visible history reaches the saved
 * trigger. The saved configuration is reused, so a reply does not inspect the
 * chat when automatic hiding is off; only an unknown or mismatched state is loaded.
 * Only runs where Mewmory is on, so the hidden messages stay remembered.
 */
export async function hideOverflowAutomatically({ limit } = {}) {
    if (autoHiding || restoringVisibility || !getMewmoryLocator() || neverHides()) return 0;
    const scope = getMewmoryScope();
    autoHiding = true;
    let failed = false;
    // Neconyan: every reply runs this, so one failure is shown once and only logged while it lasts.
    const reportFailure = message => {
        failed = true;
        console.warn('Mewmory could not hide older messages automatically:', message);
        if (shownAutoHideFailure?.scope === scope && shownAutoHideFailure.message === message) return;
        shownAutoHideFailure = { scope, message };
        toastr.error(message);
    };
    try {
        if (!mewmory.config) {
            await refreshMewmory();
            if (scope !== getMewmoryScope()) return 0;
        }
        if (!mewmory.config?.autoHide) {
            // The panel may have just switched hiding on while its autosave is still queued.
            // With nothing pending, the saved setting is authoritative and no inspection is needed.
            if (!mewmoryConfigAutosave.state().pending) return 0;
            const pendingSave = await flushMewmoryConfigAutosave();
            if (scope !== getMewmoryScope() || !pendingSave.ok || !mewmory.config?.autoHide) return 0;
        }
        if (!mewmory.view && mewmory.error) {
            // The error can be left from an earlier reply, so read the chat again before reporting it.
            await refreshMewmory();
            if (scope !== getMewmoryScope()) return 0;
            if (!mewmory.view && mewmory.error) {
                reportFailure(formatLocaleSlots(translate('Could not hide older messages automatically: ${0}', 'scoped.mewmory.auto_hide_error'), mewmoryReason(mewmory.error)));
                return 0;
            }
        }
        const flushed = await flushMewmoryConfigAutosave();
        if (scope !== getMewmoryScope()) return 0;
        if (!flushed.ok) {
            reportFailure(formatLocaleSlots(translate('Could not hide older messages automatically because Mewmory settings were not saved: ${0}', 'scoped.mewmory.auto_hide_settings_error'),
                flushed.error ? mewmoryReason(flushed.error) : translate('the settings in the Mewmory panel are incomplete.')));
            return 0;
        }
        if (!mewmory.config?.autoHide) return 0;
        const locator = getMewmoryLocator();
        if (!mewmory.view || JSON.stringify(mewmory.view.locator) !== JSON.stringify(locator)) {
            await refreshMewmory();
            if (scope !== getMewmoryScope()) return 0;
        }
        if (!mewmory.view?.enabled || !mewmory.config?.autoHide) return 0;
        // Hiding reloads the chat, which cancels agents still working on it.
        while (isAgentWorkPending()) {
            if (!await waitForAgentWorkIdle({ isCancelled: () => scope !== getMewmoryScope() })) return 0;
            await refreshMewmory();
            if (scope !== getMewmoryScope() || !mewmory.view?.enabled || !mewmory.config?.autoHide) return 0;
        }
        if (mewmory.config.historyMode === 'messages') {
            if (!mewmory.config.excludeHistory) return 0;
            // Only groups the server can clear are worth a protected save. The
            // server still decides which messages it has finished reading.
            if (!plannedMessageHiding().excluded.length) return 0;
            return await hideMessageWindow(scope, true);
        }
        const value = limit ?? mewmory.config.autoHideTokens;
        if (!(value > 0)) return 0;
        // A chat that keeps changing is left alone; the next reply tries again.
        const plan = await getOverflowPlan(value, scope);
        if (plan.changed || !plan.indices.length) return 0;
        const hidden = await hideMessages(plan.indices, plan.snapshot, scope, true);
        if (hidden) {
            toastr.info(countCaption('mewmory_hid_at', hidden, value.toLocaleString()));
        }
        return hidden;
    } catch (error) {
        if (scope === getMewmoryScope()) reportFailure(formatLocaleSlots(translate('Could not hide older messages automatically: ${0}', 'scoped.mewmory.auto_hide_error'), mewmoryReason(error.message)));
        return 0;
    } finally {
        autoHiding = false;
        // A clean pass means the next failure is news again.
        if (!failed && shownAutoHideFailure?.scope === scope && scope === getMewmoryScope()) shownAutoHideFailure = null;
    }
}

function stopPendingEnableWait() {
    if (!pendingEnable) return;
    pendingEnable.waitController.abort();
    pendingEnable.waitController = new AbortController();
}

function awaitPendingEnable(scope = getMewmoryScope(), signal) {
    const active = pendingEnable;
    if (active?.scope !== scope || active.timedOut || signal?.aborted) return Promise.resolve(false);
    const waitSignal = active.waitController.signal;
    return new Promise(resolve => {
        let timerId;
        const done = (value = false) => {
            clearTimeout(timerId);
            waitSignal.removeEventListener('abort', onAbort);
            signal?.removeEventListener('abort', onAbort);
            resolve(value);
        };
        const onAbort = () => done(false);
        timerId = setTimeout(() => {
            active.timedOut = true;
            stopPendingEnableWait();
            done(false);
        }, 15000);
        timerId.unref?.();
        waitSignal.addEventListener('abort', onAbort, { once: true });
        signal?.addEventListener('abort', onAbort, { once: true });
        active.promise.then(done, () => done(false));
    });
}

async function runEnableMewmoryForNewChat(view, scope = getMewmoryScope()) {
    const current = () => scope === getMewmoryScope();
    if (!current() || chat_metadata[NEW_CHAT_MARK] || chat.filter(message => message.is_user).length > 1) return false;
    if (!view) view = await refreshMewmory();
    const metadata = chat_metadata;
    if (!current() || !mewmory.config?.enableNewChats || !view || view.enabled || metadata[NEW_CHAT_MARK]
        || chat.filter(message => message.is_user).length > 1) return false;
    try {
        try {
            await changeMewmory('enabled', { enabled: true, revision: view.revision }, { scope });
        } catch (error) {
            if (error?.status !== 409 || !current()) throw error;
            view = await refreshMewmory();
            if (!current()) return false;
            if (!view) throw new Error(mewmory.error || error.message);
            if (!view.enabled) await changeMewmory('enabled', { enabled: true, revision: view.revision }, { scope });
        }
        if (!current()) return false;
        metadata[NEW_CHAT_MARK] = true;
        await saveMetadata();
        if (!current()) return false;
        window.dispatchEvent(new Event('mewmory:configured'));
        return true;
    } catch (error) {
        if (current()) {
            mewmory.error = error.message;
            notifyMewmory();
        }
        return false;
    }
}

const currentView = () => !mewmory.view?.locator || mewmory.view.locator.chat === getMewmoryLocator()?.chat ? mewmory.view : null;

/**
 * Switches Mewmory on once in a chat the user has just started, when Settings asks for every new chat.
 * The chat keeps a mark, so switching Mewmory off afterwards sticks.
 */
export async function enableMewmoryForNewChat(view, scope = getMewmoryScope()) {
    if (pendingEnable?.scope === scope) return awaitPendingEnable(scope);
    if (scope !== getMewmoryScope() || currentView()?.enabled || chat_metadata[NEW_CHAT_MARK]
        || mewmory.config?.enableNewChats === false || chat.filter(message => message.is_user).length > 1) {
        return false;
    }
    const promise = runEnableMewmoryForNewChat(view, scope).finally(() => {
        if (pendingEnable?.promise === promise) pendingEnable = null;
    });
    pendingEnable = { scope, promise, waitController: new AbortController(), timedOut: false };
    return awaitPendingEnable(scope);
}

export async function processMewmory({ all = false, checkpoint = false, unreadOnly = false } = {}) {
    if (mewmory.busy) return;
    const locator = getMewmoryLocator();
    if (!locator || !mewmory.view?.enabled) return;
    const currentKey = getMewmoryScope();
    updating = currentKey;
    clearMewmoryPress();
    mewmory.busy = true;
    mewmory.backfilling = all;
    notifyMewmory();
    try {
        if (!await flushPendingChatSaves({ silent: true })) throw new Error(uiText('This chat has unsaved changes. Save it, then update Mewmory.'));
        if (getMewmoryScope() !== currentKey) return;
        const view = await requestMewmory('process', { locator, checkpoint, all, unreadOnly, background: true });
        if (getMewmoryScope() === currentKey) {
            if (!mewmory.view || view.revision >= mewmory.view.revision) mewmory.view = view;
            mewmory.error = '';
        }
    } catch (error) {
        if (getMewmoryScope() === currentKey) refuseMewmoryPress(error);
    } finally {
        if (updating === currentKey) updating = '';
        if (getMewmoryScope() === currentKey) {
            mewmory.busy = mewmory.view?.health?.processing?.status === 'running';
            mewmory.backfilling = mewmory.busy && mewmory.view.health.processing.all;
            notifyMewmory();
            scheduleUpdate();
        }
    }
}

/**
 * The server first looks for automatic memory updates 30 s after it starts, then every 15 s. While an update is due and
 * this page holds messages Mewmory hid, the page checks every 1.5 s for this long after news of the chat, until it sees
 * the update, so a review holding them is noticed at once.
 */
const AUTOMATIC_START_MS = 35000;
/**
 * Then every 5 s until this long after the news, in case the server started late (busy with another chat, or paused at
 * a limit). Limit: an update the server starts later than this is noticed at the next slow check, 15 s doubling to
 * 2 minutes, or the next reply or change in the chat. An update that failed because the model service was busy is
 * retried by the server after about ten minutes (the worker looks at an idle chat again only then); the page keeps the
 * slow checks meanwhile and notices within them. Replies still get held messages through the ask before each reply.
 */
const AUTOMATIC_FOLLOW_MS = AUTOMATIC_START_MS + 120000;
const FOLLOW_POLL_MS = 5000;
/** When this page last had news of the chat, and the server's update as first seen after it. */
let quickPoll = { since: 0, mark: null };
const processingMark = () => {
    const processing = mewmory.view?.health?.processing;
    return JSON.stringify(processing ? [processing.id, processing.status, processing.finishedAt] : null);
};

function scheduleUpdate(delay = 1500, waitingDelay = 15000, { following = false } = {}) {
    if (!following) quickPoll = { since: Date.now(), mark: null };
    const sequence = ++updateSequence;
    const scope = getMewmoryScope();
    window.clearTimeout(timer);
    timer = window.setTimeout(async () => {
        if (scope !== getMewmoryScope()) return;
        // Nothing on this page is visible. The reader coming back schedules the next read (initMewmory).
        if (document.visibilityState === 'hidden') return;
        if (getMewmoryLocator()) await refreshMewmory();
        if (sequence !== updateSequence || scope !== getMewmoryScope()) return;
        const health = mewmory.view?.health;
        const pending = mewmory.config?.excludeHistory ? health?.checkpointPending : health?.pending;
        const waiting = mewmory.view?.enabled && mewmory.config?.autoUpdate && mewmory.config?.roles?.extractor?.enabled
            && pending > 0 && !['failed', 'cancelled'].includes(health?.processing?.status);
        // A failed update the server retries by itself because the model service was busy; it does so only after about
        // ten minutes (src/mewmory/worker.js), so it gets the slow checks, not the 5 s ones.
        const retrying = mewmory.view?.enabled && mewmory.config?.autoUpdate && mewmory.config?.roles?.extractor?.enabled
            && pending > 0 && health?.processing?.status === 'failed' && health.processing.busy === true;
        // An update the server is about to start may hold for review messages this page hid.
        const since = Date.now() - quickPoll.since;
        const holding = holdsMewmoryHidden();
        const quick = waiting && holding && since < AUTOMATIC_START_MS && (quickPoll.mark ??= processingMark()) === processingMark();
        const follow = waiting && holding && since < AUTOMATIC_FOLLOW_MS;
        if (mewmory.busy || (health?.pendingReviews || []).some(item => item.status === 'running')) scheduleUpdate(1500, 15000, { following: true });
        else if (quick) scheduleUpdate(1500, waitingDelay, { following: true });
        else if (follow) scheduleUpdate(FOLLOW_POLL_MS, waitingDelay, { following: true });
        else if (waiting || (retrying && holding)) scheduleUpdate(waitingDelay, Math.min(waitingDelay * 2, 120000), { following: true });
    }, delay);
}

export const isMewmoryOffRecord = () => chat_metadata?.[MEWMORY_OFF_RECORD_KEY] === true;

/** New messages in this chat are kept out of memory while this is on; earlier messages stay as they are. */
export async function setMewmoryOffRecord(on) {
    if (on) chat_metadata[MEWMORY_OFF_RECORD_KEY] = true;
    else delete chat_metadata[MEWMORY_OFF_RECORD_KEY];
    await saveMetadata();
    notifyMewmory();
}

function scheduleDecorate() {
    if (decorateFrame) return;
    const frame = globalThis.requestAnimationFrame ?? (callback => setTimeout(callback, 0));
    decorateFrame = frame(() => {
        decorateFrame = 0;
        decorateMessages(globalThis.document?.getElementById?.('chat'), chat, translate);
    });
}

/** Opens the Mewmory panel on what it knows about one chat message. */
export function openMessageMemories(index) {
    const message = chat[index];
    if (!message || !getMewmoryLocator()) return false;
    mewmory.focusMessage = {
        index, messageId: typeof message.mewmory_id === 'string' ? message.mewmory_id : '',
        used: Array.isArray(message.extra?.mewmoryRecall?.records) ? message.extra.mewmoryRecall.records : [],
    };
    globalThis.NeconyanShell?.openTab?.('left', 'mewmory');
    notifyMewmory();
    return true;
}

/** Open an exact record in the current chat, independent of Archive filters. */
export function openMewmoryRecord(recordId) {
    if (typeof recordId !== 'string' || !recordId || !getMewmoryLocator()) return false;
    mewmory.focusRecord = { id: recordId, scope: getMewmoryScope() };
    globalThis.NeconyanShell?.openTab?.('left', 'mewmory');
    notifyMewmory();
    return true;
}

export async function putMessageBackOnRecord(index) {
    const message = chat[index];
    if (!putBackOnRecord(message)) return false;
    await saveChatConditional();
    scheduleDecorate();
    invalidateMewmoryRefresh();
    scheduleUpdate();
    return true;
}

export async function jumpToChatMessage(index) {
    if (!Number.isSafeInteger(index) || index < 0 || index >= chat.length) return false;
    globalThis.NeconyanShell?.closeMewmory?.();
    const { executeSlashCommandsWithOptions } = await import('../slash-commands.js');
    await executeSlashCommandsWithOptions('/chat-jump ' + index);
    return true;
}

function installInChatControls() {
    eventSource.on(event_types.MESSAGE_RECEIVED, (messageId, type) => {
        const recall = lastRecall;
        lastRecall = null;
        const message = chat[Number(messageId)];
        if (!message || message.is_user || type === 'first_message') return;
        // With no local preparation, leave any recall saved by another path alone.
        const summary = recall?.scope === getMewmoryScope() ? recall.summary : undefined;
        if (stampMessage(message, { summary, offRecord: isMewmoryOffRecord() })) scheduleDecorate();
    });
    eventSource.on(event_types.MESSAGE_SENT, async messageId => {
        const message = chat[Number(messageId)];
        if (!message?.is_user || !isMewmoryOffRecord() || !stampMessage(message, { offRecord: true })) return;
        scheduleDecorate();
        await saveChatConditional();
    });
    eventSource.on(event_types.GENERATION_STOPPED, () => { lastRecall = null; });
    for (const event of [
        event_types.CHAT_CHANGED, event_types.CHAT_LOADED, event_types.MORE_MESSAGES_LOADED, event_types.CHARACTER_MESSAGE_RENDERED,
        event_types.USER_MESSAGE_RENDERED, event_types.MESSAGE_SWIPED, event_types.MESSAGE_UPDATED, event_types.MESSAGE_EDITED,
    ]) {
        eventSource.on(event, scheduleDecorate);
    }
    globalThis.document?.addEventListener?.('click', event => {
        const target = event.target instanceof Element ? event.target.closest('.mes_mewmory, .mewmory-chip') : null;
        const index = Number(target?.closest('.mes')?.getAttribute('mesid'));
        if (!target || !Number.isSafeInteger(index)) return;
        event.preventDefault();
        openMessageMemories(index);
    });
}

export function initMewmory() {
    if (initialized) return;
    initialized = true;
    installInChatControls();
    const changed = () => {
        lastRecall = null;
        selectionVersion++;
        reviewReadPending = '';
        resetReviewHoldBackoff();
        stopPendingEnableWait();
        pendingEnable = null;
        mewmory.busy = false;
        mewmory.backfilling = false;
        mewmory.view = null;
        mewmory.error = '';
        mewmory.filters = {};
        mewmory.focusMessage = null;
        invalidateMewmoryRefresh();
        void refreshMewmory();
        scheduleUpdate();
    };
    // Neconyan: a chat that only caught up with its saved copy is the same chat. Its memories are read
    // again, but work under way is not cancelled as if another chat had opened.
    const caughtUp = () => {
        invalidateMewmoryRefresh();
        void refreshMewmory();
        scheduleUpdate();
    };
    const created = () => { void enableMewmoryForNewChat(); };
    eventSource.on(event_types.CHAT_CHANGED, (_chatId, change) => change?.sameChat === true ? caughtUp() : changed());
    eventSource.on(event_types.CHAT_RENAMED, changed);
    window.addEventListener('sb:conversation-workspace-state-changed', changed);
    for (const event of [
        event_types.GENERATION_ENDED, event_types.MESSAGE_EDITED, event_types.MESSAGE_UPDATED,
        event_types.MESSAGE_SWIPED, event_types.MESSAGE_SWIPE_DELETED, event_types.MESSAGE_DELETED,
        event_types.MESSAGE_SENT, event_types.CHARACTER_EDITED, event_types.CHARACTER_DELETED, event_types.WORLDINFO_UPDATED,
        event_types.WORLDINFO_SETTINGS_UPDATED, event_types.WORLDINFO_DELETED,
    ]) {
        eventSource.on(event, () => { invalidateMewmoryRefresh(); scheduleUpdate(); });
    }
    eventSource.on(event_types.GENERATION_STARTED, (type, options, dryRun) => {
        if (dryRun) return;
        const waiting = pendingEnable?.scope === getMewmoryScope() && !pendingEnable.timedOut
            ? awaitPendingEnable(pendingEnable.scope, options?.signal) : undefined;
        // A reply that starts before this page noticed a held review still gets the held messages.
        if (options?.isAuxiliaryGeneration || type === 'impersonate' || (!reviewReading && !hideWrite && !mayShowHeldBeforeReply())) return waiting;
        return (async () => {
            await waiting;
            await reviewReading?.catch(() => {});
            // Automatic hiding may be saving and reloading the chat; the ask waits for that rather than run beside it.
            while (hideWrite) await hideWrite;
            if (mayShowHeldBeforeReply()) await showHeldForReview(getMewmoryScope(), { beforeReply: true, signal: options?.signal });
        })();
    });
    eventSource.on(event_types.GENERATION_STOPPED, stopPendingEnableWait);
    eventSource.on(event_types.GENERATION_ENDED, () => void hideOverflowAutomatically());
    eventSource.on(event_types.CHAT_CREATED, created);
    eventSource.on(event_types.GROUP_CHAT_CREATED, created);
    // Chats without a greeting never announce themselves, so their first message counts as the start.
    eventSource.on(event_types.MESSAGE_SENT, async () => {
        // A blank story asks once, when it is made. A passage in an older one is no new start.
        if (getMewmoryLocator()?.standalone) return;
        const active = pendingEnable?.scope === getMewmoryScope() ? pendingEnable : null;
        if (active) {
            if (active.timedOut) return;
            const waitSignal = active.waitController.signal;
            await awaitPendingEnable(active.scope);
            if (active.timedOut || waitSignal.aborted) return;
        }
        if (currentView()?.enabled || chat_metadata[NEW_CHAT_MARK] || mewmory.config?.enableNewChats === false
            || chat.filter(message => message.is_user).length !== 1) return;
        return enableMewmoryForNewChat();
    });
    // A tab that comes back reads Mewmory at once, whatever poll was waiting.
    window.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') scheduleUpdate(0);
    });
    window.addEventListener('mewmory:configured', () => { invalidateMewmoryRefresh(); void refreshMewmory(); scheduleUpdate(); });
    window.addEventListener('storage', event => {
        if (event.key !== MEWMORY_CONFIG_CHANGED_KEY || !event.newValue) return;
        const revision = Number(event.newValue);
        if (!Number.isSafeInteger(revision) || revision <= (Number(mewmory.config?.revision) || 0)) return;
        invalidateMewmoryRefresh();
        void refreshMewmory(undefined, { force: true });
    });
    scheduleUpdate();
}

export function syncMewmoryMacroUse(context) {
    if (context?.locator?.chat && getMewmoryScope() === context.scope) context.mewmoryMacrosUsed = Boolean(getPreparedMewmoryContext(context.locator.chat)?.mewmoryMacrosUsed);
}

export function updatePreparedMewmoryPresentation(context) {
    if (context?.locator?.chat && getMewmoryScope() === context.scope) setPreparedMewmoryContext(context.locator.chat, context);
}

export async function prepareMewmoryGeneration(messages, { signal, mewmoryCatchUpOverride, rewritesLast = false } = {}) {
    const locator = getMewmoryLocator();
    lastRecall = null;
    setPreparedMewmoryContext(null, null);
    if (!locator) return { enabled: false, chat: messages };
    const currentKey = getMewmoryScope();
    // A group speaker who missed lines recalls only memories built from what they heard.
    const viewers = hasRestrictedGroupHistory() ? getGroupPromptViewers() : null;
    const generation = getChatGeneration();
    mewmory.preparing = true;
    notifyMewmory();
    try {
        if (pendingEnable?.scope === currentKey && !pendingEnable.timedOut) await awaitPendingEnable(currentKey, signal);
        if (!await flushPendingChatSaves({ silent: true })) throw new Error(uiText('This chat has unsaved changes. Save it, then send again so Mewmory can add memories.'));
        if (getChatGeneration() !== generation || getMewmoryScope() !== currentKey) throw new Error(uiText('The active chat changed.'));
        invalidateMewmoryRefresh();
        const tokenizer = getFriendlyTokenizerName();
        const history = messages.filter(message => Number.isInteger(message.mewmorySourceIndex)).map(message => ({
            index: message.mewmorySourceIndex,
            text: (locator.standalone ? '' : String(message.name || '') + ': ') + String(message.mes || ''),
        }));
        // With memory off for this chat the server answers before it needs the
        // prompt. Sending the whole history anyway costs a large request on
        // every reply, so ask without it and resend only if the view was stale.
        const omittedHistory = mewmory.view?.enabled === false && !mewmoryCatchUpOverride;
        const input = {
            locator, tokenizer, integrity: chat_metadata.integrity,
            ...(mewmoryCatchUpOverride ? { mewmoryCatchUpOverride } : {}),
            ...(rewritesLast ? { rewritesLast: true } : {}),
            ...(viewers ? { viewers } : {}),
            ...(omittedHistory ? { historyOmitted: true } : { history }),
        };
        let result = await requestMewmory('prepare', input, { signal });
        if (result.needsHistory) {
            delete input.historyOmitted;
            input.history = history;
            result = await requestMewmory('prepare', input, { signal });
        }
        if (result.waiting) {
            if (!result.extractorEnabled || mewmory.config?.roles?.extractor?.error) {
                throw Object.assign(new Error(uiText('Enable and configure Facts and events to record older messages, or reply now with the extra original messages.')), { code: 'MEWMORY_WAIT_FAILED' });
            }
            const snapshot = result.waitSnapshot;
            const toast = toastr.info(t`Waiting for memory before replying…`, 'Mewmory', { timeOut: 0, extendedTimeOut: 0 });
            try {
                await observeMewmoryCatchUp({ snapshot, deadline: Date.now() + MEWMORY_CATCH_UP_TIMEOUT_MS, signal,
                    check: async (captured, { signal: requestSignal }) => {
                        result = await requestMewmory('prepare', { ...input, mewmoryWaitSnapshot: captured }, { signal: requestSignal });
                        return { ready: !result.waiting, pending: result.pending, processing: result.processing };
                    },
                    start: async (_captured, { signal: requestSignal }) => requestMewmory('process',
                        { locator, all: true, checkpoint: true, unreadOnly: true, background: true }, { signal: requestSignal }),
                    onProgress: status => {
                        if (Number.isSafeInteger(status.pending)) toast?.find('.toast-message').text(countCaption('mewmory_waiting', status.pending));
                    },
                });
            } catch (error) {
                if (signal?.aborted) throw Object.assign(new Error('Stopped waiting for memory.'), { code: 'MEWMORY_WAIT_ABORTED' });
                if (!signal?.aborted && !error.code) error.code = 'MEWMORY_WAIT_FAILED';
                throw error;
            } finally {
                if (toast) toastr.clear(toast);
            }
        }
        if (getChatGeneration() !== generation || getMewmoryScope() !== currentKey) throw new Error(uiText('The active chat changed while memories were being picked. Send again.'));
        if (!result.enabled) {
            lastRecall = { scope: currentKey, summary: null };
            return { enabled: false, chat: messages };
        }
        const excluded = new Set(result.excludedIndices);
        mewmory.error = result.inspection?.error || result.inspection?.indexError || '';
        if (mewmory.view?.enabled) {
            mewmory.view.preview = result;
            mewmory.view.previewCurrent = true;
        }
        // Agents check whose view these memories were recalled for before reading them.
        if (viewers) result.viewers = viewers;
        setPreparedMewmoryContext(locator.chat, result);
        return { ...result, locator, tokenizer, scope: currentKey, chat: messages.filter(message => !excluded.has(message.mewmorySourceIndex)) };
    } catch (error) {
        if (getMewmoryScope() === currentKey) mewmory.error = error.message;
        throw error;
    } finally {
        mewmory.preparing = false;
        notifyMewmory();
    }
}

export async function validateMewmoryGeneration(context, prompt, { signal } = {}) {
    lastRecall = null;
    if (!context?.enabled) return;
    try {
        const plainText = typeof prompt === 'string' ? prompt : prompt.map(message => typeof message.content === 'string'
            ? message.content : JSON.stringify(message.content)).join('\n');
        for (const block of [context.npcText, context.memoryText].filter(Boolean)) {
            if (!plainText.replace(/\r/g, '').includes(block.replace(/\r/g, ''))) throw new Error(uiText('Your prompt settings removed the memories Mewmory added, so nothing was sent. Check that your prompt template keeps the Mewmory block.'));
        }
        await requestMewmory('validate', { locator: context.locator, fingerprint: context.validationFingerprint }, { signal });
        lastRecall = { scope: context.scope, summary: recallSummary(context.inspection) };
    } catch (error) {
        if (!signal?.aborted) toastr.error(mewmoryReason(error.message), 'Mewmory');
        throw error;
    }
}
