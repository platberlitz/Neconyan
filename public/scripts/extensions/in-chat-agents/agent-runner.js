import { automaticGenerationSuppressed, messageAutomaticGenerationSuppressed as messageGenerationSuppressed } from '../../generation-outcome.js';
import {
    chat,
    chat_metadata,
    ensureSwipes,
    extension_prompt_roles,
    extension_prompt_types,
    extension_prompts,
    setExtensionPrompt,
    setAgentGenerationContextProvider,
    substituteParams,
    substituteParamsExtended,
    getCurrentChatId,
    getGeneratingModel,
    itemizedPrompts,
    normalizeContentText,
    saveChatDebounced,
    stopGeneration,
    streamingProcessor,
    syncMesToSwipe,
    updateMessageTokenAccounting,
} from '../../../script.js';
import { extension_settings, getContext } from '../../extensions.js';
import { resolveActiveAuthorsNote } from '../../authors-note-profiles.js';
import { groupContextMembers } from '../../group-member-context.js';
import { getCurrentLocale, localizeMessage, t, translate } from '../../i18n.js';
import { formatLocaleNumber, formatLocaleSlots } from '../../localization-format.js';
import { shownError } from '../../shown-error.js';
import { uiText } from '../../ui-text.js';
import { eventSource, event_types } from '../../events.js';
import { is_group_generating } from '../../group-chats.js';
import { getGroupMemberRole } from '../../group-chat-roles.js';
import { getGroupTurn, groupTurnForMessage, isGroupTalkBurstActive, isGroupTurnOpen, onGroupTalkBurstEnded } from '../../group-chat-turn-state.js';
import { describeGroupCardMembers, effectiveCompanionGroupCadence, GROUP_CADENCE_TURN, groupMembersAllow } from './group-agent-policy.js';
import { canGroupTargetSee, filterGroupPromptMessages, filterGroupTargetMessages, getGroupPromptViewers, groupTargetViewers, readGroupSceneRules, sameGroupViewers, withGroupTargetPrompt } from '../../group-chat-visibility.js';
import { POPUP_RESULT, POPUP_TYPE, callGenericPopup } from '../../popup.js';
import { ToolManager } from '../../tool-calling.js';
import {
    areAgentsGloballyEnabled,
    getAgentById,
    getAgents,
    getAgentRegexScripts,
    getEnabledAgents,
    getEnabledToolAgents,
    getAgentConnectionFallbacks,
    getAgentLengthTarget,
    getAgentTargetLanguage,
    getGlobalSettings,
    getPromptTransformMode,
    isAgentRuntimeAllowed,
    isCompanionAgent,
    isTrackerFixAgent,
    isTranslatorAgent,
    isPathfinderSubmoduleEnabled,
    saveAgent,
    isToolAgent,
    normalizePreProcessMaxTokens,
    normalizePromptTransformContextMessages,
    normalizePromptTransformMaxTokens,
    resolveCompanionConnectionProfile,
    resolveConnectionProfile,
} from './agent-store.js';
import { regexFromString, uuidv4 } from '../../utils.js';
import { resetChatBackupSequence } from '../../chat-backup-sequence.js';
import { withReadOnlyVariables } from '../../variable-read-only.js';
import { isKimiK3Model } from '../../openai-model-capabilities.js';
import { isGenerationLengthFinish } from '../../generation-request-controls.js';
import { resolveExpressionsAgentProfile } from '../expressions/expressions-agent-utils.js';
import { buildFallbackPromptText, extractProfileResponseText } from './llm-utils.js';
import {
    buildPromptTransformCharacterContext,
    buildPromptTransformRecentChat,
    formatPromptTransformCharacterContext,
    resolveCharacterContextNames,
    shouldIncludePromptTransformCharacterContext,
} from './prompt-transform-context.js';
import { characterMatchesName } from '../../character-names.js';
import { getTrackerRepairConnectionProfile, getTrackerRepairTimeoutMs, isTrackerRepairRunAgent, markTrackerRepairRunAgent } from './tracker-repair-run.js';
import { buildAgentContextMacros, captureGroupCards, capturePresetPrompts, captureSecretsTrackerState, captureTrackerState, getPreparedActiveLore, getPreparedMewmoryContext, getPreparedPresetPrompts, PRESET_PROMPTS_MACRO, SECRETS_TRACKER_MACRO, setPreparedActiveLore, setPreparedPresetPrompts, TRACKER_STATE_MACRO, usesAgentMacro, usesGroupCardsMacro } from './agent-context-macros.js';
import { buildContinuityCorrectionsText, CONTINUITY_CORRECTIONS_MACRO, CONTINUITY_NOTES_MACRO, continuityCorrectionsFromRuns, latestContinuityNotes } from './continuity-link.js';
import { getConnectionProfileDisplayName, getConnectionProfileModelName } from './profile-utils.js';
import { describeAgentRunModel } from './model-label.js';
import {
    appendHelperPrefillMessages,
    parseHelperPrefillMessages,
    prepareHelperPartialPrefill,
    joinHelperPartialPrefill,
    stripPrefilledReasoning,
} from '../helper-prefill.js';
import { assistantPrefillWasSkipped } from '../../assistant-prefill.js';
import {
    getToolAction,
    getToolFormatter,
} from './tool-action-registry.js';
import {
    getSettings as getPathfinderRuntimeSettings,
    replaceSettings as replacePathfinderRuntimeSettings,
    isPathfinderSelfWrite,
} from './pathfinder/tree-store.js';
import { onPathfinderWorldInfoUpdated, onPathfinderWorldInfoRenamed, onPathfinderWorldInfoDeleted } from './pathfinder/entry-manager.js';
import { initializePromptStore, setPromptStorePersistHook } from './pathfinder/prompts/prompt-store.js';
import { getDefaultPrompts, getDefaultPipelines } from './pathfinder/prompts/default-prompts.js';
import { getPathfinderToolDefinitions } from './pathfinder/tool-definitions.js';
import { getContextualLorebooks, getForcedToolChoice, getReadableBooks, prepareToolCall } from './pathfinder/pathfinder-tool-bridge.js';
import { confirmToolCall, shouldConfirmToolCall } from './pathfinder/tool-confirmation.js';
import { injectPathfinderRetrieval, PATHFINDER_RETRIEVAL_PROMPT_KEYS, runSidecarRetrieval } from './pathfinder/sidecar-retrieval.js';
import { setPathfinderRetrievalState } from './pathfinder/activation-policy.js';
import { resetAutoSummaryCount, shouldAutoSummarize } from './pathfinder/auto-summary.js';
import { getPathfinderRuntimeCacheKey, resolvePathfinderCardScopeFromContext } from './pathfinder/runtime-view.js';
import { buildRegexScriptRefsForAgent, cacheAgentRegexScripts, migrateLegacyRegexSnapshotsInMessages } from './regex-snapshot-store.js';
import { AGENT_REGEX_PLACEMENT, applyRegexScriptList } from './regex-scripts.js';
import { outputTokenRetryLimit, getCompanionReferenceIds, stripEmptyOutputSentinelLines } from './companion/companion-shared.js';
import { COMPANION_GROUP_TURN_SUBJECT } from './companion/companion-progress.js';
import {
    getTrackerMetadataKey,
    getTrackerSavedValue,
    inspectTrackerRepairState as inspectTrackerRepairStateWithScripts,
    mergeTrackerRepairPayload,
    repairTrackerFieldOrder,
    TRACKER_REPAIR_INSTRUCTION,
    writeTrackerMetadataValue,
} from './tracker-state.js';
import { buildPromptTransformSynthesisMessages, composePromptTransformDraft, runPromptTransformStages } from './prompt-transform-synthesis.js';
import { groupByRequest, postPromptBatches } from './single-prompt.js';
import { isLikelyMainReplyRefusal, isLikelyPromptTransformRefusal } from './prompt-transform-refusal.js';
import { buildThinkingRecoveryMessages, cleanThinkingRecoveryOutput, formatToolResults, isThinkingRecoveryAgent, isThinkingRecoveryEligible, precedingToolInvocations, thinkingRecoveryInput, THINKING_RECOVERY_RUN_EXTRA_KEY } from './thinking-recovery.js';
import { isStreamCompleted, setContinuationEmptyMarker } from '../../stream-completion.js';
import { runAgentActionOnServer } from './server-agent-actions.js';
import { setAgentWorkProbe, waitForAgentWorkIdle } from './agent-work-state.js';
import { mapWithConcurrency, PARALLEL_AGENT_REQUEST_LIMIT } from './request-concurrency.js';
import { clearAllAgentProgressToasts, groupSpeakerSubject, setAgentProgressToastTranslator, showAgentProgressToast } from './agent-progress-toast.js';
import { describePromptTransformProgress, installRoleplayPreviewPostGenProgress, POST_GEN_PROGRESS_TITLE } from './post-gen-progress.js';

setAgentProgressToastTranslator((text, key) => translate(text, key));

const PROMPT_KEY_PREFIX = 'inchat_agent_';
const AUTHORS_NOTE_PROMPT_KEY = '2_floating_prompt';
const PATHFINDER_AUTO_SUMMARY_PROMPT_KEY = 'pathfinder_zz_auto_summary';
const MESSAGE_EXTRA_KEY = 'inChatAgents';
const POST_PROCESSING_RUNS_EXTRA_KEY = 'inChatAgentPostRuns';
const PATHFINDER_RETRIEVAL_CACHE_EXTRA_KEY = 'pathfinderRetrievalCache';
export const PROMPT_RUNS_EXTRA_KEY = 'inChatAgentPromptRuns';
export const PROMPT_TRANSFORM_HISTORY_KEY = 'inChatAgentTransformHistory';
const PROMPT_TRANSFORM_RERUN_PROVENANCE_KEY = 'inChatAgentRerunProvenance';
const PROMPT_TRANSFORM_REDO_KEY = 'inChatAgentTransformRedo';
export const PRE_GENERATION_INTERCEPT_HISTORY_KEY = 'inChatAgentPreGenerationInterceptHistory';
const MAX_TRANSFORM_HISTORY = 10;
const MAX_PATHFINDER_RETRIEVAL_CACHE = 6;
const MAX_PATHFINDER_SWIPE_RETRIEVAL_MEMORY = 8;
const PATHFINDER_RETRIEVAL_CONTEXT_MESSAGE_LIMIT = 10;
const pendingRefreshTimeouts = new Map();
const pendingRegexSnapshotSaves = new WeakSet();
const migratedLegacyRegexSnapshotChatIds = new Set();
const GREETING_GENERATION_TYPE = 'first_message';
const IMPERSONATE_GENERATION_TYPE = 'impersonate';
export const COMPANION_OUTPUT_GENERATION_TYPE = 'companion_output';
const PREPEND_PROMPT_TRANSFORM_TEMPLATE_IDS = new Set([
    'tpl-scene-tracker',
    'tpl-time-tracker',
]);
const IMPERSONATE_PROMPT_TRANSFORM_TEMPLATE_IDS = new Set([
    'tpl-proofreader',
    'tpl-prose-polisher',
]);
const PREPEND_PROMPT_TRANSFORM_TAG_RE = /\[(?:SCENE|TIME)\|/;
const ASSISTANT_RESPONSE_WRAPPER_RE = /^\s*<assistant_response>\s*([\s\S]*?)\s*<\/assistant_response>\s*$/i;
const CONTEXT_INTERCEPT_OUTPUT_RE = /^\s*<context>\s*([\s\S]*?)\s*<\/context>\s*$/i;
const BODY_GENERATING_FLAG_GRACE_MS = 1500;
const DEFERRED_POST_PROCESSING_RETRY_MS = 50;
const LATEST_ASSISTANT_POST_PROCESSING_FALLBACK_WINDOW_MS = 30000;
const MISSED_GENERATION_END_RECOVERY_MS = 200;
const POST_PROCESSING_RETRY_DELAY_MS = 1500;
const POST_PROCESSING_MAX_RETRIES = 2;
const POST_PROCESSING_RETRY_WAIT_WINDOW_MS = 30000;
const PATHFINDER_SUMMARIZE_TOOL_NAME = 'Pathfinder_Summarize';
const PRE_GENERATION_INTERCEPT_TIMING = 'pre-generation';
const POST_MAIN_GENERATION_INTERCEPT_TIMING = 'post-main-generation';

/** @type {{ generationType: string, activeAgentIds: string[], chatId: string } | null} */
let pendingGenerationSnapshot = null;
let internalPromptTransformDepth = 0;
let companionPromptTransformDepth = 0;
let isGenerationInProgress = false;
// Retain ownership through saved-reply rendering; only the next main generation replaces it.
let isNativeRoleplayGeneration = false;
let generationStopRequested = false;
const deferredPostProcessingQueue = new Map();
let deferredPostProcessingTimeout = null;
let latestAssistantPostProcessingFallbackTimeout = null;
let scheduledPostProcessingRetryCount = 0;
let latestAssistantPostProcessingFallbackDeadline = 0;
let postGenerationRecoveryTimeout = null;
let missedGenerationEndRecoveryTimeout = null;
let agentRunnerInitialized = false;
let postGenerationRecoveryHooksInitialized = false;
let postGenerationRecoveryObserver = null;
const activePromptTransformToasts = new Set();
const POST_GEN_RUNNING_TOAST_TIMEOUT_MS = 5000;
const agentGenerationStateListeners = new Set();
// Manual message rewrites must not wait behind Companions, including manually started ones.
const manualAgentRunQueues = [false, true].map(companion => ({
    companion, runs: [], processing: false, cancelRequested: false,
}));
let parallelManualRunCount = 0;
let agentGenerationCancelRevision = 0;
const promptTransformIdleResolvers = new Set();
const pendingGenerationRecords = new Map();
let generationStartChatId = '';
let postProcessingInvalidatedByChatChange = false;
let generationStartChatLength = 0;
let generationStartLastAssistantIndex = -1;
let generationStartLastAssistantMessage = null;
let generationStartLastAssistantRevision = '';
let generationStartedAt = 0;
let lastMainGenerationEndedAt = 0;
let currentMainGenerationType = 'normal';
// The type Generate was called with: regenerate and swipe both normalise to 'normal'.
let currentMainGenerationRequestType = 'normal';
let postProcessingGenerationRunId = 0;
let swipeNavigationPending = false;
const activeAgentRequestAbortControllers = new Set();
const activePathfinderRetrievalAbortControllers = new Set();
const activeToolApprovals = new Map();
const pathfinderRetrievalCacheSession = uuidv4();
// ponytail: invalidate all retrieval caches on book changes; use per-book revisions only if this becomes costly.
let pathfinderRetrievalCacheRevision = 0;
// Neconyan: the retrieval a reply was generated with is remembered in memory so
// the first swipe of that reply reuses the lore already picked for it instead of
// paying for a second retrieval call. The key covers the messages before the
// reply and the lorebook revision, so an edited message still retrieves fresh.
const pathfinderSwipeRetrievalMemory = new Map();
let pathfinderToolRevision = 0;
let pathfinderRetrievalRun = null;
let pathfinderChatSyncRevision = 0;
let activePathfinderRetrievalToast = null;
let activeInitialGenerationToast = null;
let companionRuntime = null;

export function registerCompanionRuntime(runtime = null) {
    companionRuntime = runtime && typeof runtime === 'object' ? runtime : null;
}

export function getAgentGenerationCancelRevision() {
    return agentGenerationCancelRevision;
}

export function isAgentGenerationStopped() {
    return generationStopRequested;
}

export function getAgentGenerationContext() {
    return {
        chatId: getCurrentSnapshotChatId(),
        runId: postProcessingGenerationRunId,
        cancelRevision: agentGenerationCancelRevision,
    };
}

function shouldDeferAgentRegularBackup() {
    return Boolean(isGenerationInProgress || internalPromptTransformDepth > 0 || isMainGenerationStillActive());
}

function getLatestUserMessage() {
    for (let index = chat.length - 1; index >= 0; index--) {
        const message = chat[index];
        if (message?.is_user) {
            return message;
        }
    }

    return null;
}

// A group answers one user message with several replies (each member, then any
// 'Let them talk' burst), so a keyword Companion fires on the first of them only.
// user message -> Map<agent id, generation run that fired it>
const groupCompanionKeywordRuns = new WeakMap();

function isGroupCompanionKeywordRepeat(agent, generationType, userMessage) {
    if (generationType !== 'normal' || currentMainGenerationRequestType !== 'normal' || !userMessage) return false;
    const runId = groupCompanionKeywordRuns.get(userMessage)?.get(agent.id);
    return runId !== undefined && runId !== postProcessingGenerationRunId;
}

function rememberGroupCompanionKeywordRuns(snapshot) {
    const userMessage = getLatestUserMessage();
    if (!getContext()?.groupId || snapshot?.generationType !== 'normal' || currentMainGenerationRequestType !== 'normal' || !userMessage) return;
    for (const agent of getSnapshotAgents(snapshot)) {
        if (!isCompanionAgent(agent) || !agent.conditions?.triggerKeywords?.length) continue;
        const runs = groupCompanionKeywordRuns.get(userMessage) ?? new Map();
        if (!runs.has(agent.id)) runs.set(agent.id, postProcessingGenerationRunId);
        groupCompanionKeywordRuns.set(userMessage, runs);
    }
}

function isRegexLiteral(value = '') {
    return /^\/[\s\S]+\/[a-z]*$/i.test(String(value ?? '').trim());
}

function companionTriggerMatches(keyword, messageText) {
    const normalizedKeyword = String(keyword ?? '').trim();
    if (!normalizedKeyword) {
        return false;
    }

    if (isRegexLiteral(normalizedKeyword)) {
        try {
            const regex = regexFromString(normalizedKeyword);
            if (regex instanceof RegExp) {
                return regex.test(messageText);
            }
        } catch (error) {
            console.warn('[InChatAgents] Invalid Companion trigger regex:', normalizedKeyword, error);
        }
    }

    return messageText.toLowerCase().includes(normalizedKeyword.toLowerCase());
}

function saveChatDebouncedForAgent({ deferBackup = shouldDeferAgentRegularBackup() } = {}) {
    saveChatDebounced({ deferBackup: Boolean(deferBackup), completeDeferredBackup: !deferBackup });
}

/**
 * Saves the chat through the host and reports whether the host accepted the save.
 * The host returns `true` on success and `false` (or throws) when the save was declined.
 * @returns {Promise<boolean>}
 */
async function saveChatForAgent(context, { deferBackup = shouldDeferAgentRegularBackup() } = {}) {
    if (typeof context?.saveChat !== 'function') {
        return false;
    }

    try {
        const saved = await context.saveChat({ deferBackup: Boolean(deferBackup), completeDeferredBackup: !deferBackup });
        // Legacy hosts resolve undefined on success; only an explicit false means declined.
        return saved !== false;
    } catch (error) {
        console.error('[In-Chat Agents] Chat save failed.', error);
        return false;
    }
}

function migrateLegacyRegexSnapshotsForCurrentChat(chatId = getCurrentChatId()) {
    const migrationKey = String(chatId ?? '');
    if (!migrationKey || migratedLegacyRegexSnapshotChatIds.has(migrationKey) || chat.length === 0) {
        return;
    }

    migratedLegacyRegexSnapshotChatIds.add(migrationKey);
    const migrated = migrateLegacyRegexSnapshotsInMessages(chat, MESSAGE_EXTRA_KEY);
    if (migrated > 0) {
        saveChatDebounced();
    }
}

/** Track which tool names were registered by the agent system so we can cleanly unregister only our own. */
const agentRegisteredToolNames = new Set();

/** Guard to prevent re-registration during generation when WORLDINFO_UPDATED fires. */
let toolSyncDuringGeneration = false;
let pendingToolSync = false;

/** Recursion depth tracker for tool-call passes. */
let toolRecursionDepth = 0;

/** Tracks automatic post-processing per generated message revision so fallback events cannot double-apply agents. */
const processedPostProcessingRuns = new WeakMap();
const processedPostProcessingRunsByIndex = new Map();
const postProcessingInFlightKeys = new Map();
const postProcessingTargets = new WeakMap();
const messageEditRevisions = new WeakMap();
/** Message -> streaming processor and generation type whose regex snapshot is already stored. */
const streamRegexSnapshots = new WeakMap();
const postProcessingInterruptionWarned = new WeakSet();
// Agent failures already shown for a reply; its automatic retries do not show them again.
const agentFailureToastsShown = new WeakMap();
let chatLoadRevision = 0;

export function getAgentPostProcessingTarget(message) {
    if (!message) return undefined;
    // Manual Companions need the same accepted-rewrite tracking as automatic stages.
    let target = postProcessingTargets.get(message);
    if (!target?.valid || !isMessageTargetCurrent(message, target.state)) {
        if (target) target.valid = false;
        target = { text: message.mes, valid: true, state: captureMessageTargetState(message) };
        postProcessingTargets.set(message, target);
    }
    return target;
}

function setPostProcessingText(message, text, target = null) {
    if (target && (!target.valid || !isMessageTargetCurrent(message, target.state) || target.text !== message.mes)) {
        target.valid = false;
        return false;
    }
    message.mes = text;
    if (target) {
        target.text = text;
        target.state.mes = text;
    }
    return true;
}

// A request outlives the state it was built from. Capture the text and swipe the agent
// read, and refuse to apply its output once the user (or another run) moved on.
export function captureMessageTargetState(message, messageIndex = chat.indexOf(message)) {
    return {
        mes: message?.mes,
        swipeId: message?.swipe_id ?? 0,
        messageIndex,
        chatId: getCurrentSnapshotChatId(),
        chatLoadRevision,
        editRevision: messageEditRevisions.get(message) ?? 0,
    };
}

// Dialogue Colours can recolour a reply while its agents are running. Only colour markup
// is ignored; a real text edit still invalidates the pending rewrite. When it fixes a reply it
// may also rewrite a model's own colour tags (`<font color=red>`, a `[COLOR:` line) and quote
// entities, so this matches the server's rule in src/generation/roleplay-chat-follow.js.
export function isDialogueColourOnlyChange(before, after) {
    if (typeof before !== 'string' || typeof after !== 'string' || before === after) return false;
    const plain = value => value.replace(/<\/?font\b[^>]*>/gi, '')
        .replace(/\s*\[COLORS?:[^\]\n]*\]/gi, '')
        .replace(/&(?:quot|#34|#x22);/gi, '"')
        .replace(/&(?:apos|#39|#x27);/gi, '\'')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&amp;/gi, '&')
        .trim();
    return plain(before) === plain(after);
}

export function isMessageTargetCurrent(message, captured, messageIndex = null, { text = true, revision = true } = {}) {
    if (!message || !captured) {
        return false;
    }
    if (text && message.mes !== captured.mes && isDialogueColourOnlyChange(captured.mes, message.mes)) {
        captured.mes = message.mes;
        const target = postProcessingTargets.get(message);
        if (target?.state === captured) target.text = message.mes;
    }
    if ((text && message.mes !== captured.mes) || (message.swipe_id ?? 0) !== captured.swipeId
        || captured.chatId !== getCurrentSnapshotChatId() || captured.chatLoadRevision !== chatLoadRevision
        || (revision && captured.editRevision !== (messageEditRevisions.get(message) ?? 0))) {
        return false;
    }
    const numericIndex = messageIndex === null || messageIndex === undefined ? captured.messageIndex : Number(messageIndex);
    if (Number.isInteger(numericIndex) && numericIndex >= 0 && chat[numericIndex] !== message) {
        return false;
    }
    return true;
}

function invalidateMessageTarget(message) {
    if (!message) return;
    messageEditRevisions.set(message, (messageEditRevisions.get(message) ?? 0) + 1);
    const target = postProcessingTargets.get(message);
    if (target) target.valid = false;
}

// A silent stop is indistinguishable from "the agents did nothing", which is what makes an
// interrupted pipeline feel random. Tell the user once per reply when their reply is untouched.
function warnPostProcessingInterrupted(message, detail = '') {
    if (!message) {
        return;
    }
    console.warn('[InChatAgents] Agent work was interrupted before it finished.', detail || '');
    if (postProcessingInterruptionWarned.has(message)) {
        return;
    }
    postProcessingInterruptionWarned.add(message);
    const suffix = detail ? ` (${String(detail).slice(0, 160)})` : '';
    try {
        toastr.warning(`Agent work was interrupted before it finished${suffix}. Your reply is unchanged; run the agents again.`, 'In-Chat Agents', {
            timeOut: 10000,
            extendedTimeOut: 12000,
        });
    } catch {
        // A toast failure must not mask the original problem.
    }
}
// A failed or interrupted pipeline used to leave every enabled agent unapplied until the user
// re-ran them one by one. Retry the whole run a couple of times instead, but only while the reply
// it was working on is still the current one; a retry must never touch an edited, swiped or
// replaced reply, and it must never fight a generation that is already running.
function schedulePostProcessingRetry(messageIndex, generationType, activationSnapshot, message, { cancelRevision, targetState, retryAttempt, failureDetail, deadline }) {
    const retryDeadline = deadline ?? Date.now() + POST_PROCESSING_RETRY_WAIT_WINDOW_MS;
    scheduledPostProcessingRetryCount++;
    setTimeout(() => {
        scheduledPostProcessingRetryCount--;
        if (generationStopRequested || agentGenerationCancelRevision !== cancelRevision || !areAgentsGloballyEnabled()) {
            return;
        }
        if (chat[messageIndex] !== message || !isMessageTargetCurrent(message, targetState, messageIndex)) {
            return;
        }
        if (isMainGenerationStillActive()) {
            if (Date.now() < retryDeadline) {
                schedulePostProcessingRetry(messageIndex, generationType, activationSnapshot, message, { cancelRevision, targetState, retryAttempt, failureDetail, deadline: retryDeadline });
            } else {
                warnPostProcessingInterrupted(message, failureDetail);
            }
            return;
        }
        processReceivedMessage(messageIndex, generationType, activationSnapshot, retryAttempt + 1);
    }, POST_PROCESSING_RETRY_DELAY_MS);
}

const stoppedStreamingMessageIndexes = new Set();
let stoppedGenerationRunId = -1;

function escapeToastHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export function isAgentGenerationActive() {
    return internalPromptTransformDepth > 0 || manualAgentRunQueues.some(queue => queue.processing || queue.runs.length > 0) || parallelManualRunCount > 0 || activePathfinderRetrievalAbortControllers.size > 0;
}

// Anything that reloads the chat (Mewmory hiding older messages) checks this
// first, because a reload cancels every agent still working on the reply.
function isAgentWorkPending() {
    return isAgentGenerationActive()
        || isGenerationInProgress
        || postProcessingInFlightKeys.size > 0
        || deferredPostProcessingQueue.size > 0
        || scheduledPostProcessingRetryCount > 0
        || latestAssistantPostProcessingFallbackTimeout !== null;
}

export function onAgentGenerationStateChanged(listener) {
    if (typeof listener !== 'function') {
        return () => {};
    }

    agentGenerationStateListeners.add(listener);
    return () => agentGenerationStateListeners.delete(listener);
}

function notifyAgentGenerationStateChanged() {
    const active = isAgentGenerationActive();

    for (const listener of agentGenerationStateListeners) {
        try {
            listener(active);
        } catch (error) {
            console.warn('[InChatAgents] Agent generation state listener failed:', error);
        }
    }
}

function notifyPromptTransformIdle() {
    for (const pending of promptTransformIdleResolvers) {
        if (isPromptTransformIdle(pending.includeCompanions)) {
            promptTransformIdleResolvers.delete(pending);
            pending.resolve();
        }
    }

    if (internalPromptTransformDepth === 0) {
        scheduleDeferredPostProcessingFlush(0);
    }
}

function isPromptTransformIdle(includeCompanions) {
    return internalPromptTransformDepth === (includeCompanions ? 0 : companionPromptTransformDepth);
}

function waitForPromptTransformIdle(includeCompanions) {
    if (isPromptTransformIdle(includeCompanions)) {
        return Promise.resolve();
    }

    return new Promise(resolve => promptTransformIdleResolvers.add({ resolve, includeCompanions }));
}

function clearManualAgentRunQueue(queue) {
    const queuedRuns = queue.runs.splice(0);

    for (const queuedRun of queuedRuns) {
        queuedRun.resolve(null);
    }

    return queuedRuns.length;
}

export function cancelAgentGeneration() {
    const wasActive = isAgentGenerationActive();
    const queuedCount = manualAgentRunQueues.reduce((count, queue) => {
        queue.cancelRequested = true;
        return count + clearManualAgentRunQueue(queue);
    }, 0);
    agentGenerationCancelRevision++;

    generationStopRequested = true;
    invalidateToolApprovals();
    releaseToolAgentRegistrations();

    clearLatestAssistantPostProcessingFallback();
    clearDeferredPostProcessing();
    clearMissedGenerationEndRecoveryCheck();
    clearAllPromptTransformRunningToasts();
    clearAllAgentProgressToasts();
    clearInitialGenerationToast();
    clearPathfinderRetrievalToast();
    abortActiveAgentRequests('Agent generation cancelled by user.');
    abortActivePathfinderRetrieval('Pawthfinder retrieval cancelled by user.');
    clearPathfinderExtensionPrompts();

    const stopped = wasActive ? stopGeneration() : false;
    notifyAgentGenerationStateChanged();

    if (stopped || wasActive || queuedCount > 0) {
        let stopMessage = 'Stopping agent generation...';
        if (queuedCount === 1) {
            stopMessage = `Stopping agent generation and clearing ${queuedCount} queued run...`;
        } else if (queuedCount > 1) {
            stopMessage = `Stopping agent generation and clearing ${queuedCount} queued runs...`;
        }
        toastr.info(stopMessage);
        return true;
    }

    toastr.info('No agent generation is currently running.');
    return false;
}

function abortActiveAgentRequests(reason = 'Agent generation cancelled.') {
    const error = reason instanceof Error ? reason : new Error(String(reason));

    for (const controller of activeAgentRequestAbortControllers) {
        controller.abort(error);
    }

    activeAgentRequestAbortControllers.clear();
}

// Matches isStoppedRequest in text-backend-failures.js: a timeout or a dropped connection is a
// failure to report, not a Stop the user pressed.
function isAbortSignalTriggered(error, signal = null) {
    if (signal?.aborted) {
        return signal.reason?.name !== 'TimeoutError';
    }
    if (error?.name === 'TimeoutError' || error?.code === 'GENERATION_CONNECTION_LOST') {
        return false;
    }
    return error?.name === 'AbortError';
}

function abortActivePathfinderRetrieval(reason = 'Pawthfinder retrieval cancelled.') {
    const error = reason instanceof Error ? reason : new Error(String(reason));
    pathfinderRetrievalRun?.controller.abort(error);
    pathfinderRetrievalRun = null;

    for (const controller of activePathfinderRetrievalAbortControllers) {
        controller.abort(error);
    }

    activePathfinderRetrievalAbortControllers.clear();
    notifyAgentGenerationStateChanged();
}

function invalidateToolApprovals(force = false) {
    for (const [controller, isCurrent] of activeToolApprovals) {
        if (force || !isCurrent()) controller.abort();
    }
}

function releaseToolAgentRegistrations() {
    toolSyncDuringGeneration = false;
    if (pendingToolSync) syncToolAgentRegistrations();
}

function showPathfinderRetrievalToast() {
    if (activePathfinderRetrievalToast) {
        return;
    }

    activePathfinderRetrievalToast = toastr.info('Pawthfinder is processing lore for this reply...', 'Please wait', { timeOut: 0, extendedTimeOut: 0 });
}

function clearPathfinderRetrievalToast() {
    if (!activePathfinderRetrievalToast) {
        return;
    }

    toastr.clear(activePathfinderRetrievalToast);
    activePathfinderRetrievalToast = null;
}

function showInitialGenerationToast() {
    if (activeInitialGenerationToast) {
        return;
    }

    activeInitialGenerationToast = toastr.info('Generating initial message', 'In-Chat Agents', { timeOut: 0, extendedTimeOut: 0 });
}

function clearInitialGenerationToast() {
    if (!activeInitialGenerationToast) {
        return;
    }

    toastr.clear(activeInitialGenerationToast);
    activeInitialGenerationToast = null;
}

function shouldShowPathfinderRetrievalToast(pathfinderAgent) {
    const settings = pathfinderAgent?.settings ?? {};
    // Neconyan: with no readable lorebooks the retrieval finishes instantly and
    // injects nothing, so the 'processing lore' toast would be pure noise.
    return Boolean(settings.pipelineEnabled || settings.sidecarEnabled) && getReadableBooks().length > 0;
}

async function processManualAgentRunQueue(queue) {
    if (queue.processing) {
        return;
    }

    queue.processing = true;
    notifyAgentGenerationStateChanged();

    try {
        while (queue.runs.length > 0) {
            if (queue.cancelRequested) {
                break;
            }

            await waitForPromptTransformIdle(queue.companion);

            if (queue.cancelRequested) {
                break;
            }

            const queuedRun = queue.runs.shift();
            if (!queuedRun) {
                continue;
            }

            notifyAgentGenerationStateChanged();

            try {
                const result = await queuedRun.operation();
                queuedRun.resolve(result);
            } catch (error) {
                queuedRun.reject(error);
            } finally {
                notifyAgentGenerationStateChanged();
            }
        }
    } finally {
        clearManualAgentRunQueue(queue);
        queue.cancelRequested = false;
        queue.processing = false;
        notifyAgentGenerationStateChanged();
    }
}

/**
 * Normalizes a manual-run target. Plain numbers/strings keep the historical
 * "run on this chat message" meaning; objects can address the composer text box
 * or a companion result on a message.
 * @param {number|string|{ kind?: string, messageIndex?: number, companionAgentId?: string }} target
 * @returns {{ kind: 'message'|'composer'|'companion', messageIndex: number, companionAgentId: string }}
 */
function normalizeManualRunTarget(target) {
    if (typeof target === 'number' || typeof target === 'string') {
        return { kind: 'message', messageIndex: Number(target), companionAgentId: '' };
    }

    const kind = ['message', 'composer', 'companion'].includes(String(target?.kind ?? '').trim())
        ? String(target.kind).trim()
        : 'message';

    return {
        kind,
        messageIndex: Number(target?.messageIndex ?? -1),
        companionAgentId: String(target?.companionAgentId ?? '').trim(),
    };
}

function enqueueManualAgentRun(agentId, target) {
    const submitted = target;
    target = normalizeManualRunTarget(target);
    target.message = submitted?.message ?? chat[target.messageIndex];
    target.state = submitted?.state ?? captureMessageTargetState(target.message);
    target.composer = submitted?.composer ?? (target.kind === 'composer' ? document.querySelector('#send_textarea') : null);
    target.composerText = submitted?.composerText ?? target.composer?.value;
    target.isCurrent = typeof submitted?.isCurrent === 'function' ? submitted.isCurrent : () => true;
    target.acceptWrite = submitted?.acceptWrite;
    target.queueNotice = submitted?.queueNotice;
    if (target.kind === 'companion' && typeof submitted?.isCurrent !== 'function' && companionRuntime?.captureCompanionResultTarget) {
        let isCurrent = companionRuntime.captureCompanionResultTarget(target.messageIndex, target.companionAgentId);
        target.isCurrent = () => isCurrent();
        target.acceptWrite = () => { isCurrent = companionRuntime.captureCompanionResultTarget(target.messageIndex, target.companionAgentId); };
    }
    const queue = manualAgentRunQueues[isCompanionAgent(getAgentById(agentId)) ? 1 : 0];
    const cancelRevision = agentGenerationCancelRevision;
    return enqueueManualOperation(queue, target, () => executeManualAgentRun(agentId, target, cancelRevision), cancelRevision);
}

function enqueueManualOperation(queue, target, operation, cancelRevision) {
    if (agentGenerationCancelRevision !== cancelRevision) return Promise.resolve(null);
    const wasAlreadyActive = isAgentGenerationActive();
    queue.cancelRequested = false;
    if (!isGenerationInProgress) {
        generationStopRequested = false;
    }

    const executionMode = queue.companion && getGlobalSettings().appendAgentsExecutionMode !== 'sequential' ? 'parallel' : 'sequential';

    if (executionMode === 'parallel') {
        if (wasAlreadyActive) {
            toastr.info('Running agent in parallel.');
        }

        parallelManualRunCount++;
        notifyAgentGenerationStateChanged();

        return (async () => {
            try {
                return await operation();
            } finally {
                parallelManualRunCount = Math.max(0, parallelManualRunCount - 1);
                notifyAgentGenerationStateChanged();
            }
        })();
    }

    return new Promise((resolve, reject) => {
        const mustWait = queue.processing || !isPromptTransformIdle(queue.companion);
        queue.runs.push({
            target,
            operation,
            resolve,
            reject,
        });

        if (mustWait && !target.queueNotice?.shown) {
            toastr.info('Queued agent run.');
            if (target.queueNotice) target.queueNotice.shown = true;
        }

        notifyAgentGenerationStateChanged();
        void processManualAgentRunQueue(queue);
    });
}

// Only an accepted manual write can advance a waiting target. Check every guard
// before writing, so a user edit or replaced target is never made current again.
function applyManualTargetWrite(target, write) {
    const pendingTargets = manualAgentRunQueues[0].runs.map(run => run.target).filter(pending => {
        try {
            if (!pending.isCurrent()) return false;
        } catch {
            return false;
        }
        if (target.kind === 'composer') {
            return pending.kind === 'composer' && pending.composer === target.composer
                && pending.composerText === target.composer.value
                && pending.state.chatId === getCurrentSnapshotChatId() && pending.state.chatLoadRevision === chatLoadRevision;
        }
        if (pending.message !== target.message || !isMessageTargetCurrent(pending.message, pending.state, pending.messageIndex)) return false;
        return target.kind === 'message' || (pending.kind === 'companion' && pending.companionAgentId === target.companionAgentId);
    });
    const result = write();
    if (result === false) return result;
    for (const pending of pendingTargets) {
        if (pending.kind === 'composer') pending.composerText = pending.composer.value;
        else pending.state.mes = pending.message.mes;
        pending.acceptWrite?.();
    }
    return result;
}

function isPathfinderToolAgent(agent) {
    return agent?.sourceTemplateId === 'tpl-pathfinder' ||
        agent?.name === 'Pawthfinder' ||
        agent?.name === 'Pathfinder' ||
        (agent?.category === 'tool' && agent?.tools?.some(tool => tool.name?.startsWith('Pathfinder_')));
}

export function getPathfinderRuntimeAgent(agents = getEnabledToolAgents()) {
    if (!isPathfinderSubmoduleEnabled()) {
        return null;
    }

    const owner = getEnabledToolAgents().filter(agent => isPathfinderToolAgent(agent) && isAgentRuntimeAllowed(agent))
        .sort((a, b) => (Number(a.injection?.order) || 0) - (Number(b.injection?.order) || 0) || String(a.id).localeCompare(String(b.id)))[0];
    return agents.find(agent => agent.id === owner?.id) ?? null;
}

function getAgentToolByName(agent, toolName) {
    return Array.isArray(agent?.tools)
        ? agent.tools.find(tool => tool?.name === toolName)
        : null;
}

export function isPathfinderToolEnabledForAgent(agent, toolName) {
    const states = agent?.settings?.toolStates;
    if (states && typeof states === 'object' && Object.prototype.hasOwnProperty.call(states, toolName)) {
        return states[toolName] !== false;
    }

    const savedTool = getAgentToolByName(agent, toolName);
    return savedTool?.enabled !== false;
}

function getPathfinderToolStateMap(agent) {
    return Object.fromEntries(
        getPathfinderToolDefinitions().map(tool => [tool.name, isPathfinderToolEnabledForAgent(agent, tool.name)]),
    );
}

let pathfinderPromptStoreAgentId = null;

function syncPathfinderRuntimeSettings(agent = getPathfinderRuntimeAgent()) {
    const currentRuntimeSettings = getPathfinderRuntimeSettings();
    // Adopt each newly active agent's persisted prompt store and rebuild the
    // cache. For repeated syncs of the same agent, the cache remains the
    // source of truth so unsaved in-memory edits are not overwritten.
    const agentId = agent?.id ?? null;
    const hydratePrompts = Boolean(agent?.settings) && agentId !== pathfinderPromptStoreAgentId;
    const pipelinePrompts = hydratePrompts ? (agent.settings.pipelinePrompts ?? {}) : currentRuntimeSettings.pipelinePrompts;
    const pipelines = hydratePrompts ? (agent.settings.pipelines ?? {}) : currentRuntimeSettings.pipelines;

    // Replace, not merge: merging can never clear a key, so switching
    // Pawthfinder agents would inherit the previous agent's lorebooks
    // and permissions.
    const nextRuntimeSettings = agent?.settings
        ? {
            ...agent.settings,
            toolStates: getPathfinderToolStateMap(agent),
            pipelinePrompts,
            pipelines,
        }
        : {
            pipelinePrompts,
            pipelines,
        };

    replacePathfinderRuntimeSettings(nextRuntimeSettings);

    if (hydratePrompts) {
        pathfinderPromptStoreAgentId = agentId;
        initializePromptStore(getDefaultPrompts(), getDefaultPipelines());
    }
}

function getRegisterableAgentTools(agent) {
    if (isPathfinderToolAgent(agent)) {
        if (!isPathfinderSubmoduleEnabled()) {
            return [];
        }

        const enabledTools = getPathfinderToolDefinitions()
            .filter(tool => isPathfinderToolEnabledForAgent(agent, tool.name));

        if (agent?.settings?.sidecarEnabled) {
            return enabledTools;
        }

        return enabledTools.filter(tool => tool.name === PATHFINDER_SUMMARIZE_TOOL_NAME);
    }

    return (agent.tools ?? []).filter(tool => tool.enabled !== false && tool.shouldRegister !== false);
}

/**
 * Tools whose action exists in the registry. Tools without a callable action
 * must not enter the desired set, otherwise a stale registration survives sync.
 */
function getCallableAgentTools(agent) {
    return getRegisterableAgentTools(agent).filter(tool => {
        if (getToolAction(tool.actionKey)) {
            return true;
        }
        console.warn(`[InChatAgents] Tool "${tool.name}" has actionKey "${tool.actionKey}" with no registered action. Skipping.`);
        return false;
    });
}

function isPathfinderSummarizeToolEnabled(agent) {
    return isPathfinderToolEnabledForAgent(agent, PATHFINDER_SUMMARIZE_TOOL_NAME);
}

export function getToolRecursionState() {
    return {
        depth: toolRecursionDepth,
        limit: ToolManager.RECURSE_LIMIT ?? 5,
        registeredToolNames: [...agentRegisteredToolNames],
    };
}

export async function syncPathfinderAgentLorebooksForCurrentChat(agent = getPathfinderRuntimeAgent(), { persist = false } = {}) {
    if (!isPathfinderSubmoduleEnabled()) {
        return false;
    }

    if (!agent || !isPathfinderToolAgent(agent) || !isAgentRuntimeAllowed(agent)) {
        return false;
    }

    const chatId = getCurrentSnapshotChatId();
    const revision = pathfinderChatSyncRevision;
    const books = [...new Set(getContextualLorebooks().filter(Boolean))];
    const isCurrent = () => revision === pathfinderChatSyncRevision && chatId === getCurrentSnapshotChatId()
        && getPathfinderRuntimeAgent()?.id === agent.id;
    const update = current => {
        if (!current || !isCurrent() || current.settings?.autoSyncLorebooksOnChatChange === false) return null;
        const settings = current.settings ?? {};
        const contextualBooks = books.filter(book => settings.bookPermissions?.[book]?.enabled !== false);
        const selectedLorebook = contextualBooks[0] ?? '';
        const currentBooks = settings.enabledLorebooks ?? [];
        if (currentBooks.length === contextualBooks.length && currentBooks.every((book, index) => book === contextualBooks[index])
            && (settings.selectedLorebook ?? '') === selectedLorebook) return null;
        return { ...current, settings: { ...settings, enabledLorebooks: contextualBooks, selectedLorebook } };
    };
    let saved;
    if (persist) {
        saved = await saveAgent(agent.id, { update });
    } else {
        const current = getAgentById(agent.id) ?? agent;
        saved = update(current);
        if (saved) current.settings = saved.settings;
    }
    if (!saved || !isCurrent()) return false;
    syncToolAgentRegistrations();
    notifyAgentGenerationStateChanged();

    console.info('[Pawthfinder] Synced enabled lorebooks to the current chat context.', {
        lorebooks: saved.settings.enabledLorebooks,
    });
    return true;
}

/**
 * Syncs tool registrations for all enabled tool-category agents.
 * Unregisters tools from disabled agents, registers tools from enabled ones.
 */
export function syncToolAgentRegistrations() {
    try { globalThis.NeconyanCrashDiagnostics?.updateActivity?.({ agents: { enabledCount: areAgentsGloballyEnabled() ? new Set([...getEnabledAgents(), ...getEnabledToolAgents()].map(agent => agent.id)).size : 0 } }); } catch { /* Optional diagnostics. */ }
    invalidateToolApprovals();
    if (pathfinderRetrievalRun && !pathfinderRetrievalRun.isCurrent()) {
        abortActivePathfinderRetrieval();
        clearPathfinderRetrievalToast();
        clearPathfinderExtensionPrompts();
    }
    if (toolSyncDuringGeneration) {
        pendingToolSync = true;
        return;
    }
    pendingToolSync = false;

    const desiredTools = new Set();
    const allEnabledToolAgents = areAgentsGloballyEnabled() ? getEnabledToolAgents() : [];
    const pathfinderAgent = getPathfinderRuntimeAgent(allEnabledToolAgents);
    const enabledToolAgents = allEnabledToolAgents.filter(agent => !isPathfinderToolAgent(agent) || agent.id === pathfinderAgent?.id);
    syncPathfinderRuntimeSettings(pathfinderAgent);

    for (const agent of enabledToolAgents) {
        for (const tool of getCallableAgentTools(agent)) {
            desiredTools.add(tool.name);
        }
    }

    for (const name of agentRegisteredToolNames) {
        if (!desiredTools.has(name)) {
            ToolManager.unregisterFunctionTool(name);
            agentRegisteredToolNames.delete(name);
        }
    }

    for (const agent of enabledToolAgents) {
        for (const toolDef of getCallableAgentTools(agent)) {
            const action = getToolAction(toolDef.actionKey);
            const formatMessage = getToolFormatter(toolDef.formatMessageKey) ?? (async () => `Calling ${toolDef.displayName}...`);

            ToolManager.registerFunctionTool({
                name: toolDef.name,
                displayName: toolDef.displayName,
                description: toolDef.description,
                parameters: toolDef.parameters,
                action: async (args, callerContext = {}) => {
                    if (!isAgentRuntimeAllowed(agent)) return '';
                    const { cancelRevision, runId, chatId } = getAgentGenerationContext();
                    const lorebookRevision = pathfinderToolRevision;
                    const controller = new AbortController();
                    const callerSignal = callerContext?.signal ?? null;
                    const callerIsCurrent = typeof callerContext?.isCurrent === 'function' ? callerContext.isCurrent : () => true;
                    const abortFromCaller = () => controller.abort();
                    if (callerSignal?.aborted) return 'The user declined this tool call. Continue the response without it and do not retry.';
                    const isCurrent = () => {
                        const liveAgent = getEnabledToolAgents().find(item => item.id === agent.id);
                        return !controller.signal.aborted && !callerSignal?.aborted && callerIsCurrent()
                            && !generationStopRequested && areAgentsGloballyEnabled()
                            && cancelRevision === agentGenerationCancelRevision && runId === postProcessingGenerationRunId
                            && lorebookRevision === pathfinderToolRevision
                            && chatId === getCurrentSnapshotChatId() && liveAgent && isAgentRuntimeAllowed(liveAgent)
                            && (!isPathfinderToolAgent(liveAgent) || getPathfinderRuntimeAgent()?.id === agent.id)
                            && getRegisterableAgentTools(liveAgent).some(tool => tool.name === toolDef.name && tool.actionKey === toolDef.actionKey)
                            && getToolAction(toolDef.actionKey) === action;
                    };
                    const declined = 'The user declined this tool call. Continue the response without it and do not retry.';
                    if (!isCurrent()) return declined;

                    activeToolApprovals.set(controller, isCurrent);
                    try {
                        callerSignal?.addEventListener?.('abort', abortFromCaller, { once: true });
                        let prepared = { args, options: { signal: controller.signal, isCurrent } };
                        if (shouldConfirmToolCall(toolDef.name, getEnabledToolAgents().find(item => item.id === agent.id)?.settings)) {
                            prepared = await prepareToolCall(toolDef, args, prepared.options);
                            if (!isCurrent()) return declined;
                            const approved = await confirmToolCall(toolDef.displayName ?? toolDef.name, prepared.args, controller.signal);
                            if (!approved) return declined;
                        }
                        if (!isAgentRuntimeAllowed(agent)) return '';
                        if (!isCurrent()) return declined;
                        return await action(prepared.args, prepared.options);
                    } finally {
                        callerSignal?.removeEventListener?.('abort', abortFromCaller);
                        activeToolApprovals.delete(controller);
                    }
                },
                formatMessage,
                shouldRegister: async () => isAgentRuntimeAllowed(agent),
                stealth: toolDef.stealth ?? false,
            });

            agentRegisteredToolNames.add(toolDef.name);
        }
    }
}

function normalizeGenerationType(generationType) {
    const normalized = String(generationType ?? '').trim().toLowerCase();
    switch (normalized) {
        case 'continue':
        case 'append':
        case 'appendfinal':
            return 'continue';
        case GREETING_GENERATION_TYPE:
        case 'impersonate':
        case 'quiet':
        case COMPANION_OUTPUT_GENERATION_TYPE:
            return normalized;
        default:
            return 'normal';
    }
}

function isGreetingGenerationType(generationType) {
    return String(generationType ?? '').trim().toLowerCase() === GREETING_GENERATION_TYPE;
}

function isImpersonateGenerationType(generationType) {
    return normalizeGenerationType(generationType) === IMPERSONATE_GENERATION_TYPE;
}

function getUserMessageName() {
    try {
        const context = getContext();
        const userName = String(context?.name1 ?? '').trim();

        return userName || 'User';
    } catch {
        return 'User';
    }
}

function getStreamingTarget(messageIndex) {
    if (!Number.isInteger(Number(messageIndex))) {
        return null;
    }

    const liveStreamingProcessor = streamingProcessor;
    if (!liveStreamingProcessor || Number(liveStreamingProcessor.messageId) !== Number(messageIndex)) {
        return null;
    }

    return liveStreamingProcessor;
}

function isStreamingMessageStillActive(messageIndex) {
    const liveStreamingProcessor = getStreamingTarget(messageIndex);
    if (!liveStreamingProcessor) {
        return false;
    }

    return Boolean(
        !liveStreamingProcessor.isFinished ||
        isGenerationInProgress ||
        isBodyGenerationFlagBlocking(),
    );
}

function isBodyGenerationFlagBlocking() {
    if (document.body?.dataset?.generating !== 'true') {
        return false;
    }

    if (isGenerationInProgress) {
        return true;
    }

    if (!lastMainGenerationEndedAt) {
        return false;
    }

    return Date.now() - lastMainGenerationEndedAt < BODY_GENERATING_FLAG_GRACE_MS;
}

function isMainGenerationStillActive() {
    return Boolean(
        isGenerationInProgress ||
        isBodyGenerationFlagBlocking(),
    );
}

function wasStreamingMessageStopped(messageIndex) {
    const numericMessageIndex = Number(messageIndex);
    if (!Number.isInteger(numericMessageIndex)) {
        return false;
    }

    if (stoppedStreamingMessageIndexes.has(numericMessageIndex)) {
        return true;
    }

    const liveStreamingProcessor = getStreamingTarget(messageIndex);
    if (!liveStreamingProcessor) {
        return false;
    }

    const isStopped = Boolean(
        generationStopRequested ||
        liveStreamingProcessor.isStopped ||
        liveStreamingProcessor.abortController?.signal?.aborted,
    );

    if (isStopped) {
        stoppedStreamingMessageIndexes.add(numericMessageIndex);
    }

    return isStopped;
}

function clearDeferredPostProcessing(messageIndex = null) {
    if (messageIndex !== null && messageIndex !== undefined) {
        const numericMessageIndex = Number(messageIndex);
        if (Number.isInteger(numericMessageIndex)) {
            deferredPostProcessingQueue.delete(numericMessageIndex);
        }
    } else {
        deferredPostProcessingQueue.clear();
    }

    if (deferredPostProcessingQueue.size === 0 && deferredPostProcessingTimeout) {
        clearTimeout(deferredPostProcessingTimeout);
        deferredPostProcessingTimeout = null;
    }
}

function clearLatestAssistantPostProcessingFallback() {
    if (!latestAssistantPostProcessingFallbackTimeout) {
        latestAssistantPostProcessingFallbackDeadline = 0;
        return;
    }

    clearTimeout(latestAssistantPostProcessingFallbackTimeout);
    latestAssistantPostProcessingFallbackTimeout = null;
    latestAssistantPostProcessingFallbackDeadline = 0;
}

function clearPostGenerationRecoveryCheck() {
    if (!postGenerationRecoveryTimeout) {
        return;
    }

    clearTimeout(postGenerationRecoveryTimeout);
    postGenerationRecoveryTimeout = null;
}

function clearMissedGenerationEndRecoveryCheck() {
    if (!missedGenerationEndRecoveryTimeout) {
        return;
    }

    clearTimeout(missedGenerationEndRecoveryTimeout);
    missedGenerationEndRecoveryTimeout = null;
}

function clearPostGenerationStateAfterCompletion() {
    if (
        isGenerationInProgress ||
        internalPromptTransformDepth > 0 ||
        postProcessingInFlightKeys.size > 0 ||
        deferredPostProcessingQueue.size > 0 ||
        generationStopRequested ||
        postProcessingInvalidatedByChatChange
    ) {
        return;
    }

    pendingGenerationSnapshot = null;
    clearLatestAssistantPostProcessingFallback();
    clearPostGenerationRecoveryCheck();
    clearMissedGenerationEndRecoveryCheck();
}

function normalizeSnapshotChatId(chatId) {
    return chatId === null || chatId === undefined ? '' : String(chatId);
}

function getCurrentSnapshotChatId() {
    try {
        return normalizeSnapshotChatId(getCurrentChatId());
    } catch {
        return '';
    }
}

function isActivationSnapshotForCurrentChat(snapshot) {
    if (!snapshot) {
        return false;
    }

    return normalizeSnapshotChatId(snapshot.chatId) === getCurrentSnapshotChatId();
}

function isCurrentGenerationChatStale() {
    return generationStartChatId && generationStartChatId !== getCurrentSnapshotChatId();
}

function clearPendingPostProcessingForChatChange() {
    if (isGenerationInProgress || pendingGenerationSnapshot || deferredPostProcessingQueue.size > 0) {
        postProcessingInvalidatedByChatChange = true;
    }

    isGenerationInProgress = false;
    agentGenerationCancelRevision++;
    invalidateToolApprovals();
    abortActiveAgentRequests();
    abortActivePathfinderRetrieval();
    clearPathfinderRetrievalToast();
    clearInChatAgentExtensionPrompts();
    releaseToolAgentRegistrations();
    generationStopRequested = false;
    generationStartChatId = getCurrentSnapshotChatId();
    pendingGenerationSnapshot = null;
    processedPostProcessingRunsByIndex.clear();
    clearDeferredPostProcessing();
    clearLatestAssistantPostProcessingFallback();
    clearPostGenerationRecoveryCheck();
    clearMissedGenerationEndRecoveryCheck();
    notifyAgentGenerationStateChanged();
}

function hasGenerationWorkFromBeforeChatChange() {
    return Boolean(
        isGenerationInProgress
        || pendingGenerationSnapshot
        || deferredPostProcessingQueue.size > 0
        || isCurrentGenerationChatStale(),
    );
}

// The invalidation stays set until the next generation starts, and recovery
// checks run on every chat DOM change. Once the old generation's work is gone,
// clearing again only cancels later agent runs and forces a page-wide layout
// through the state listeners, which on a long chat freezes the page.
function discardPostProcessingInvalidatedByChatChange() {
    if (postProcessingInvalidatedByChatChange && !hasGenerationWorkFromBeforeChatChange()) {
        return;
    }

    clearPendingPostProcessingForChatChange();
}

function clearStalePendingGenerationSnapshot() {
    if (!pendingGenerationSnapshot || isActivationSnapshotForCurrentChat(pendingGenerationSnapshot)) {
        return false;
    }

    clearPendingPostProcessingForChatChange();
    return true;
}

function cloneActivationSnapshot(snapshot, generationType) {
    const normalizedGenerationType = normalizeGenerationType(snapshot?.generationType ?? generationType);
    const snapshotChatId = snapshot && Object.hasOwn(snapshot, 'chatId')
        ? snapshot.chatId
        : getCurrentSnapshotChatId();

    return {
        generationType: normalizedGenerationType,
        activeAgentIds: Array.isArray(snapshot?.activeAgentIds)
            ? [...snapshot.activeAgentIds]
            : [],
        chatId: normalizeSnapshotChatId(snapshotChatId),
    };
}

function normalizeMessageRunValue(value) {
    if (value instanceof Date) {
        return value.toISOString();
    }

    if (value === null || value === undefined) {
        return '';
    }

    return String(value);
}

function getActiveSwipeInfo(message, { create = false } = {}) {
    if (!message || message.is_user) {
        return null;
    }

    if (create) {
        ensureSwipes(message);
    }

    if (typeof message.swipe_id !== 'number' || !Array.isArray(message.swipe_info)) {
        return null;
    }

    const swipeInfo = message.swipe_info[message.swipe_id];
    if (!swipeInfo || typeof swipeInfo !== 'object') {
        return null;
    }

    if (create && (!swipeInfo.extra || typeof swipeInfo.extra !== 'object')) {
        swipeInfo.extra = {};
    }

    return swipeInfo;
}

function cloneAgentExtraValue(value) {
    return value === undefined ? undefined : structuredClone(value);
}

export function getAgentExtraValue(message, key) {
    const swipeInfo = getActiveSwipeInfo(message);
    if (swipeInfo?.extra && key in swipeInfo.extra) {
        return swipeInfo.extra[key];
    }

    // Messages saved before swipe_info existed get a backfilled empty swipe extra; the
    // history still lives on message.extra, so fall back to it rather than losing it.
    return message?.extra?.[key];
}

export function setAgentExtraValue(message, key, value) {
    if (!message) {
        return;
    }

    message.extra ??= {};
    message.extra[key] = value;

    const swipeInfo = getActiveSwipeInfo(message, { create: true });
    if (swipeInfo?.extra) {
        swipeInfo.extra[key] = cloneAgentExtraValue(value);
    }
}

export function deleteAgentExtraValue(message, key) {
    if (!message) {
        return;
    }

    if (message.extra && Object.hasOwn(message.extra, key)) {
        delete message.extra[key];
    }

    const swipeInfo = getActiveSwipeInfo(message);
    if (swipeInfo?.extra && Object.hasOwn(swipeInfo.extra, key)) {
        delete swipeInfo.extra[key];
    }
}

function hasAgentExtraValue(message, key) {
    const swipeInfo = getActiveSwipeInfo(message);
    if (swipeInfo?.extra) {
        return Object.hasOwn(swipeInfo.extra, key);
    }

    return Boolean(
        (message?.extra && Object.hasOwn(message.extra, key)),
    );
}

function syncAssistantMessageTextToSwipe(message) {
    if (!message || message.is_user || message.is_system) {
        return;
    }

    ensureSwipes(message);

    if (typeof message.swipe_id === 'number' && Array.isArray(message.swipes) && typeof message.swipes[message.swipe_id] === 'string') {
        message.swipes[message.swipe_id] = message.mes;
    }
}

// Agents can load in a different order after a reload, so run keys list them sorted.
function getRunKeyAgentIds(activationSnapshot) {
    return Array.isArray(activationSnapshot?.activeAgentIds)
        ? [...new Set(activationSnapshot.activeAgentIds.map(String))].sort().join(',')
        : '';
}

// Keys saved before the Agent list was sorted still describe the same run.
function normalizeStoredRunKey(runKey) {
    const separator = runKey.lastIndexOf('|');
    if (separator < 0) {
        return runKey;
    }
    const agentIds = runKey.slice(separator + 1);
    return agentIds
        ? `${runKey.slice(0, separator + 1)}${[...new Set(agentIds.split(','))].sort().join(',')}`
        : runKey;
}

function getPostProcessingRunKey(message, generationType, activationSnapshot = null) {
    const snapshotAgentIds = getRunKeyAgentIds(activationSnapshot);
    const swipeInfo = getActiveSwipeInfo(message);

    return [
        normalizeGenerationType(activationSnapshot?.generationType ?? generationType),
        normalizeMessageRunValue(swipeInfo?.gen_started ?? message?.gen_started),
        normalizeMessageRunValue(swipeInfo?.gen_finished ?? message?.gen_finished),
        normalizeMessageRunValue(swipeInfo?.send_date ?? message?.send_date),
        normalizeMessageRunValue(message?.swipe_id),
        snapshotAgentIds,
    ].join('|');
}

function getPostProcessingIndexRunKey(message, messageIndex, generationType, activationSnapshot = null) {
    const numericMessageIndex = Number(messageIndex);
    if (!Number.isInteger(numericMessageIndex)) {
        return '';
    }

    const snapshotAgentIds = getRunKeyAgentIds(activationSnapshot);

    return [
        postProcessingGenerationRunId,
        numericMessageIndex,
        Number.isInteger(Number(message?.swipe_id)) ? Number(message.swipe_id) : 0,
        normalizeGenerationType(activationSnapshot?.generationType ?? generationType),
        snapshotAgentIds,
    ].join('|');
}

function getStoredPostProcessingRuns(message) {
    const storedRuns = getAgentExtraValue(message, POST_PROCESSING_RUNS_EXTRA_KEY);
    return Array.isArray(storedRuns)
        ? storedRuns
        : [];
}

function getMessageRevisionKey(message) {
    const swipeInfo = getActiveSwipeInfo(message);

    return [
        normalizeMessageRunValue(swipeInfo?.gen_started ?? message?.gen_started),
        normalizeMessageRunValue(swipeInfo?.gen_finished ?? message?.gen_finished),
        normalizeMessageRunValue(swipeInfo?.send_date ?? message?.send_date),
        normalizeMessageRunValue(message?.swipe_id),
    ].join('|');
}

function getPathfinderRetrievalCacheTarget(generationType) {
    if (normalizeGenerationType(generationType) !== 'normal') {
        return null;
    }

    if (generationStartLastAssistantIndex < 0 || generationStartLastAssistantIndex !== chat.length - 1) {
        return null;
    }

    const message = chat[generationStartLastAssistantIndex];
    if (!message || message !== generationStartLastAssistantMessage || message.is_user || message.is_system) {
        return null;
    }

    return {
        message,
        messageIndex: generationStartLastAssistantIndex,
    };
}

function getPathfinderCacheMessageRole(message) {
    if (message?.is_system) {
        return 'system';
    }

    return message?.is_user ? 'user' : 'assistant';
}

function getPathfinderRetrievalContextSnapshot(targetMessageIndex) {
    const endIndex = Math.max(0, Number(targetMessageIndex));
    const startIndex = Math.max(0, endIndex - PATHFINDER_RETRIEVAL_CONTEXT_MESSAGE_LIMIT);

    return filterGroupPromptMessages(chat.slice(startIndex, endIndex)).map(message => ({
        index: chat.indexOf(message),
        role: getPathfinderCacheMessageRole(message),
        name: normalizeMessageRunValue(message?.name),
        mes: normalizeMessageRunValue(message?.mes),
        swipeId: normalizeMessageRunValue(message?.swipe_id),
        sendDate: normalizeMessageRunValue(message?.send_date),
        genStarted: normalizeMessageRunValue(message?.gen_started),
        genFinished: normalizeMessageRunValue(message?.gen_finished),
    }));
}

function normalizePathfinderCacheValue(value, seen = new WeakSet()) {
    if (value instanceof Date) {
        return value.toISOString();
    }

    if (Array.isArray(value)) {
        return value.map(item => normalizePathfinderCacheValue(item, seen));
    }

    if (value && typeof value === 'object') {
        if (seen.has(value)) {
            return '[Circular]';
        }

        seen.add(value);
        const normalized = {};
        for (const key of Object.keys(value).sort()) {
            const item = value[key];
            if (typeof item === 'function' || item === undefined) {
                continue;
            }

            normalized[key] = normalizePathfinderCacheValue(item, seen);
        }
        seen.delete(value);
        return normalized;
    }

    if (typeof value === 'bigint') {
        return String(value);
    }

    return value ?? null;
}

function getPathfinderRetrievalSettingsSnapshot(pathfinderAgent) {
    let runtimeSettings = {};
    try {
        runtimeSettings = getPathfinderRuntimeSettings() ?? {};
    } catch {
        runtimeSettings = {};
    }

    let cardScope = '';
    try {
        cardScope = getPathfinderRuntimeCacheKey({ scope: resolvePathfinderCardScopeFromContext(getContext()) });
    } catch {
        cardScope = '';
    }

    return normalizePathfinderCacheValue({
        agentId: pathfinderAgent?.id ?? '',
        settings: pathfinderAgent?.settings ?? {},
        runtimeSettings,
        cardScope,
    });
}

function buildPathfinderRetrievalCacheSignature(pathfinderAgent, activationSnapshot, generationType, cacheTarget) {
    if (!cacheTarget) {
        return '';
    }

    const signaturePayload = normalizePathfinderCacheValue({
        version: 2,
        cacheSession: pathfinderRetrievalCacheSession,
        lorebookRevision: pathfinderRetrievalCacheRevision,
        chatId: normalizeSnapshotChatId(activationSnapshot?.chatId ?? getCurrentSnapshotChatId()),
        generationType: normalizeGenerationType(generationType),
        targetMessageIndex: cacheTarget.messageIndex,
        promptKeys: PATHFINDER_RETRIEVAL_PROMPT_KEYS,
        context: getPathfinderRetrievalContextSnapshot(cacheTarget.messageIndex),
        pathfinder: getPathfinderRetrievalSettingsSnapshot(pathfinderAgent),
    });

    try {
        return JSON.stringify(signaturePayload);
    } catch {
        return '';
    }
}

function isPathfinderRetrievalCacheEntry(value) {
    return Boolean(
        value &&
        typeof value === 'object' &&
        typeof value.signature === 'string' &&
        Array.isArray(value.prompts),
    );
}

function appendPathfinderRetrievalCaches(target, value) {
    if (Array.isArray(value)) {
        target.push(...value.filter(isPathfinderRetrievalCacheEntry));
    }
}

function getStoredPathfinderRetrievalCaches(message) {
    const caches = [];
    appendPathfinderRetrievalCaches(caches, message?.extra?.[PATHFINDER_RETRIEVAL_CACHE_EXTRA_KEY]);

    if (Array.isArray(message?.swipe_info)) {
        for (const swipeInfo of message.swipe_info) {
            appendPathfinderRetrievalCaches(caches, swipeInfo?.extra?.[PATHFINDER_RETRIEVAL_CACHE_EXTRA_KEY]);
        }
    }

    const deduped = new Map();
    for (const cache of caches) {
        deduped.set(cache.signature, cache);
    }

    return [...deduped.values()];
}

function findPathfinderRetrievalCache(message, signature) {
    if (!signature) {
        return null;
    }

    return getStoredPathfinderRetrievalCaches(message).find(cache => cache.signature === signature) ?? null;
}

function getPathfinderPromptValue(key) {
    const prompt = extension_prompts[key];
    if (!prompt || prompt.value === undefined || prompt.value === null) {
        return '';
    }

    return String(prompt.value);
}

function capturePathfinderRetrievalPromptSnapshot() {
    return PATHFINDER_RETRIEVAL_PROMPT_KEYS
        .map(key => ({ key, value: getPathfinderPromptValue(key) }))
        .filter(prompt => prompt.value.trim());
}

function restorePathfinderRetrievalPromptSnapshot(cache) {
    if (!isPathfinderRetrievalCacheEntry(cache)) {
        return false;
    }

    for (const prompt of cache.prompts) {
        if (!PATHFINDER_RETRIEVAL_PROMPT_KEYS.includes(prompt?.key) || typeof prompt.value !== 'string' || !prompt.value.trim()) {
            continue;
        }

        setExtensionPrompt(
            prompt.key,
            prompt.value,
            extension_prompt_types.IN_PROMPT,
            4,
            false,
            extension_prompt_roles.SYSTEM,
        );
    }

    return true;
}

function storePathfinderRetrievalCache(message, signature, retrieval) {
    if (!message || !signature) {
        return;
    }

    const cacheEntry = {
        signature,
        prompts: capturePathfinderRetrievalPromptSnapshot(),
        retrieval: { ...retrieval, stageResults: [], metadata: {} },
        savedAt: Date.now(),
    };
    const caches = getStoredPathfinderRetrievalCaches(message).filter(cache => cache.signature !== signature);
    caches.push(cacheEntry);

    setAgentExtraValue(message, PATHFINDER_RETRIEVAL_CACHE_EXTRA_KEY, caches.slice(-MAX_PATHFINDER_RETRIEVAL_CACHE));
    saveChatDebouncedForAgent();
}

/**
 * Key for the retrieval a reply was generated with. A swipe of that reply sees
 * exactly the same messages before it, so the key deliberately leaves out the
 * message being swiped and its index.
 */
function buildPathfinderSwipeRetrievalSignature(pathfinderAgent, activationSnapshot, generationType, contextEndIndex) {
    const signaturePayload = normalizePathfinderCacheValue({
        version: 1,
        cacheSession: pathfinderRetrievalCacheSession,
        lorebookRevision: pathfinderRetrievalCacheRevision,
        chatId: normalizeSnapshotChatId(activationSnapshot?.chatId ?? getCurrentSnapshotChatId()),
        generationType: normalizeGenerationType(generationType),
        promptKeys: PATHFINDER_RETRIEVAL_PROMPT_KEYS,
        context: getPathfinderRetrievalContextSnapshot(contextEndIndex),
        pathfinder: getPathfinderRetrievalSettingsSnapshot(pathfinderAgent),
    });

    try {
        return JSON.stringify(signaturePayload);
    } catch {
        return '';
    }
}

function shouldReusePathfinderRetrievalOnSwipe(pathfinderAgent) {
    return pathfinderAgent?.settings?.reuseRetrievalOnSwipe !== false;
}

function findPathfinderSwipeRetrieval(signature) {
    if (!signature) {
        return null;
    }

    return pathfinderSwipeRetrievalMemory.get(signature) ?? null;
}

function rememberPathfinderSwipeRetrieval(signature, retrieval) {
    if (!signature || retrieval?.success !== true) {
        return;
    }

    pathfinderSwipeRetrievalMemory.delete(signature);
    pathfinderSwipeRetrievalMemory.set(signature, {
        signature,
        prompts: capturePathfinderRetrievalPromptSnapshot(),
        retrieval: { ...retrieval, stageResults: [], metadata: {} },
        savedAt: Date.now(),
    });

    while (pathfinderSwipeRetrievalMemory.size > MAX_PATHFINDER_SWIPE_RETRIEVAL_MEMORY) {
        pathfinderSwipeRetrievalMemory.delete(pathfinderSwipeRetrievalMemory.keys().next().value);
    }
}

function hasProcessedPostProcessingRun(message, runKey, messageIndex = null, indexRunKey = '') {
    const numericMessageIndex = Number(messageIndex);
    const indexRuns = Number.isInteger(numericMessageIndex)
        ? processedPostProcessingRunsByIndex.get(numericMessageIndex)
        : null;

    return Boolean(
        runKey &&
        (
            processedPostProcessingRuns.get(message)?.has(runKey) ||
            getStoredPostProcessingRuns(message).some(value => typeof value === 'string' && normalizeStoredRunKey(value) === runKey) ||
            indexRuns?.includes(runKey) ||
            (indexRunKey && indexRuns?.includes(indexRunKey))
        ),
    );
}

function markPostProcessingRunProcessed(message, runKey, messageIndex = null, indexRunKey = '') {
    if (!message || !runKey) {
        return false;
    }

    let processedRuns = processedPostProcessingRuns.get(message);
    if (!processedRuns) {
        processedRuns = new Set();
        processedPostProcessingRuns.set(message, processedRuns);
    }

    processedRuns.add(runKey);
    const storedRuns = getStoredPostProcessingRuns(message).filter(value => value !== runKey);
    storedRuns.push(runKey);
    setAgentExtraValue(message, POST_PROCESSING_RUNS_EXTRA_KEY, storedRuns.slice(-MAX_TRANSFORM_HISTORY));

    const numericMessageIndex = Number(messageIndex);
    if (Number.isInteger(numericMessageIndex)) {
        const indexRuns = (processedPostProcessingRunsByIndex.get(numericMessageIndex) ?? [])
            .filter(value => value !== runKey && value !== indexRunKey);
        indexRuns.push(runKey);
        if (indexRunKey) {
            indexRuns.push(indexRunKey);
        }
        processedPostProcessingRunsByIndex.set(numericMessageIndex, indexRuns.slice(-MAX_TRANSFORM_HISTORY));
    }

    return true;
}

function getDeferredActivationSnapshot(generationType) {
    return cloneActivationSnapshot(
        pendingGenerationSnapshot ?? buildActivationSnapshot(generationType),
        generationType,
    );
}

function isAssistantPostProcessingGenerationType(generationType) {
    return !isGreetingGenerationType(generationType) && !isImpersonateGenerationType(generationType);
}

function deferPostProcessing(messageIndex, generationType, activationSnapshot = null) {
    const numericMessageIndex = Number(messageIndex);
    if (!Number.isInteger(numericMessageIndex)) {
        return;
    }

    const snapshot = activationSnapshot
        ? cloneActivationSnapshot(activationSnapshot, generationType)
        : getDeferredActivationSnapshot(generationType);
    const existing = deferredPostProcessingQueue.get(numericMessageIndex);
    const pendingGenerationTypes = existing && existing.message === (chat[numericMessageIndex] ?? null)
        ? [...new Set([...(existing.pendingGenerationTypes ?? [existing.generationType]), snapshot.generationType])]
        : [snapshot.generationType];

    deferredPostProcessingQueue.set(numericMessageIndex, {
        messageIndex: numericMessageIndex,
        generationType: pendingGenerationTypes[0],
        pendingGenerationTypes,
        message: chat[numericMessageIndex] ?? null,
        activationSnapshot: snapshot,
        wasStreamingStopped: wasStreamingMessageStopped(numericMessageIndex),
    });

    if (!isGenerationInProgress) {
        scheduleDeferredPostProcessingFlush(DEFERRED_POST_PROCESSING_RETRY_MS);
        schedulePostGenerationRecoveryCheck(DEFERRED_POST_PROCESSING_RETRY_MS);
    } else {
        scheduleMissedGenerationEndRecoveryCheck();
    }
}

function isDeferredPostProcessingMessageCurrent(pendingMessage) {
    if (!isActivationSnapshotForCurrentChat(pendingMessage.activationSnapshot)) {
        return false;
    }

    const message = chat[pendingMessage.messageIndex];

    if (!message || message.is_user || message.is_system) {
        return false;
    }

    if (message === pendingMessage.message) {
        return true;
    }

    if (pendingMessage.message && getMessageRevisionKey(message) === getMessageRevisionKey(pendingMessage.message)) {
        return true;
    }

    if (pendingMessage.messageIndex >= generationStartChatLength) {
        return true;
    }

    return isGenerationAssistantCandidate(pendingMessage.messageIndex, message);
}

async function flushDeferredPostProcessing() {
    if (deferredPostProcessingTimeout) {
        clearTimeout(deferredPostProcessingTimeout);
        deferredPostProcessingTimeout = null;
    }

    if (deferredPostProcessingQueue.size === 0 || generationStopRequested) {
        return;
    }

    if (isGenerationInProgress) {
        return;
    }

    if (isBodyGenerationFlagBlocking()) {
        scheduleDeferredPostProcessingFlush(DEFERRED_POST_PROCESSING_RETRY_MS);
        return;
    }

    const pendingMessages = [...deferredPostProcessingQueue.values()]
        .sort((a, b) => a.messageIndex - b.messageIndex);

    for (const pendingMessage of pendingMessages) {
        if (!deferredPostProcessingQueue.has(pendingMessage.messageIndex)) {
            continue;
        }

        if (!isDeferredPostProcessingMessageCurrent(pendingMessage)) {
            deferredPostProcessingQueue.delete(pendingMessage.messageIndex);
            continue;
        }

        if (pendingMessage.wasStreamingStopped || wasStreamingMessageStopped(pendingMessage.messageIndex)) {
            deferredPostProcessingQueue.delete(pendingMessage.messageIndex);
            continue;
        }

        if (isStreamingMessageStillActive(pendingMessage.messageIndex)) {
            scheduleDeferredPostProcessingFlush(DEFERRED_POST_PROCESSING_RETRY_MS);
            return;
        }

        deferredPostProcessingQueue.delete(pendingMessage.messageIndex);
        await processReceivedMessage(pendingMessage.messageIndex, pendingMessage.generationType, pendingMessage.activationSnapshot);

        if (generationStopRequested) {
            clearDeferredPostProcessing();
            return;
        }

        if (isMainGenerationStillActive()) {
            scheduleDeferredPostProcessingFlush(DEFERRED_POST_PROCESSING_RETRY_MS);
            return;
        }
    }

    clearPostGenerationStateAfterCompletion();

    if (deferredPostProcessingQueue.size > 0) {
        scheduleDeferredPostProcessingFlush();
    }
}

function scheduleDeferredPostProcessingFlush(delayMs = 0) {
    if (deferredPostProcessingTimeout) {
        clearTimeout(deferredPostProcessingTimeout);
    }

    deferredPostProcessingTimeout = setTimeout(() => {
        deferredPostProcessingTimeout = null;
        void flushDeferredPostProcessing();
    }, delayMs);
}

function clearLatestAssistantPostProcessingFallbackTimer() {
    if (!latestAssistantPostProcessingFallbackTimeout) {
        return;
    }

    clearTimeout(latestAssistantPostProcessingFallbackTimeout);
    latestAssistantPostProcessingFallbackTimeout = null;
}

function scheduleLatestAssistantPostProcessingFallback(delayMs = DEFERRED_POST_PROCESSING_RETRY_MS) {
    clearLatestAssistantPostProcessingFallbackTimer();

    if (clearStalePendingGenerationSnapshot()) {
        latestAssistantPostProcessingFallbackDeadline = 0;
        return;
    }

    if (!latestAssistantPostProcessingFallbackDeadline) {
        latestAssistantPostProcessingFallbackDeadline = Date.now() + LATEST_ASSISTANT_POST_PROCESSING_FALLBACK_WINDOW_MS;
    }

    latestAssistantPostProcessingFallbackTimeout = setTimeout(() => {
        latestAssistantPostProcessingFallbackTimeout = null;

        if (!pendingGenerationSnapshot || generationStopRequested || isGenerationInProgress) {
            latestAssistantPostProcessingFallbackDeadline = 0;
            return;
        }

        if (isBodyGenerationFlagBlocking()) {
            if (Date.now() < latestAssistantPostProcessingFallbackDeadline) {
                scheduleLatestAssistantPostProcessingFallback(DEFERRED_POST_PROCESSING_RETRY_MS);
            } else {
                latestAssistantPostProcessingFallbackDeadline = 0;
            }
            return;
        }

        const queueResult = queueLatestAssistantPostProcessingFromSnapshot();
        scheduleDeferredPostProcessingFlush();

        if (queueResult.retry && Date.now() < latestAssistantPostProcessingFallbackDeadline) {
            scheduleLatestAssistantPostProcessingFallback(DEFERRED_POST_PROCESSING_RETRY_MS);
        } else {
            latestAssistantPostProcessingFallbackDeadline = 0;
        }
    }, delayMs);
}

function hasPostGenerationRecoveryWork() {
    if (postProcessingInvalidatedByChatChange || isCurrentGenerationChatStale()) {
        discardPostProcessingInvalidatedByChatChange();
        return false;
    }

    if (clearStalePendingGenerationSnapshot()) {
        return false;
    }

    return Boolean(
        !generationStopRequested &&
        (
            deferredPostProcessingQueue.size > 0 ||
            pendingGenerationSnapshot?.activeAgentIds?.length > 0
        ),
    );
}

function schedulePostGenerationRecoveryCheck(delayMs = 0) {
    if (!hasPostGenerationRecoveryWork() || isGenerationInProgress) {
        return;
    }

    if (postGenerationRecoveryTimeout) {
        clearTimeout(postGenerationRecoveryTimeout);
    }

    postGenerationRecoveryTimeout = setTimeout(() => {
        postGenerationRecoveryTimeout = null;

        if (!hasPostGenerationRecoveryWork() || isGenerationInProgress) {
            return;
        }

        queueLatestAssistantPostProcessingFromSnapshot();
        scheduleDeferredPostProcessingFlush();

        if (deferredPostProcessingQueue.size > 0 && !isBodyGenerationFlagBlocking()) {
            scheduleDeferredPostProcessingFlush();
        }
    }, delayMs);
}

function hasRecoverableAssistantPostProcessingCandidate() {
    if (postProcessingInvalidatedByChatChange || isCurrentGenerationChatStale()) {
        discardPostProcessingInvalidatedByChatChange();
        return false;
    }

    if (clearStalePendingGenerationSnapshot() || !pendingGenerationSnapshot || generationStopRequested) {
        return false;
    }

    const activationSnapshot = cloneActivationSnapshot(pendingGenerationSnapshot, pendingGenerationSnapshot.generationType);
    if (!isAssistantPostProcessingGenerationType(activationSnapshot.generationType)) {
        return false;
    }

    if (activationSnapshot.activeAgentIds.length === 0) {
        return false;
    }

    const messageIndex = getLatestAssistantMessageIndex();
    if (messageIndex < 0) {
        return false;
    }

    const message = chat[messageIndex];
    if (messageAutomaticGenerationSuppressed(message)) return false;
    if (!isGenerationAssistantCandidate(messageIndex, message)) {
        return false;
    }

    const runKey = getPostProcessingRunKey(message, activationSnapshot.generationType, activationSnapshot);
    const indexRunKey = getPostProcessingIndexRunKey(message, messageIndex, activationSnapshot.generationType, activationSnapshot);
    return !hasProcessedPostProcessingRun(message, runKey, messageIndex, indexRunKey);
}

function hasActiveStreamingProcessorIgnoringGenerationFlag(messageIndex) {
    const liveStreamingProcessor = getStreamingTarget(messageIndex);
    if (!liveStreamingProcessor) {
        return false;
    }

    return Boolean(
        !liveStreamingProcessor.isFinished &&
        !liveStreamingProcessor.isStopped &&
        !liveStreamingProcessor.abortController?.signal?.aborted,
    );
}

function canRecoverMissedGenerationEnd() {
    if (!isGenerationInProgress || !hasRecoverableAssistantPostProcessingCandidate()) {
        return false;
    }

    const messageIndex = getLatestAssistantMessageIndex();
    const message = chat[messageIndex];

    if (hasActiveStreamingProcessorIgnoringGenerationFlag(messageIndex)) {
        return false;
    }

    if (message?.gen_finished) {
        return true;
    }

    if (document.body?.dataset?.generating !== 'true') {
        return true;
    }

    return Date.now() - generationStartedAt > BODY_GENERATING_FLAG_GRACE_MS;
}

function recoverMissedGenerationEnd(reason = 'fallback') {
    if (clearStalePendingGenerationSnapshot() || !canRecoverMissedGenerationEnd()) {
        return false;
    }

    console.warn(`[InChatAgents] Recovering missed generation end via ${reason}; flushing queued post-processing.`);
    isGenerationInProgress = false;
    lastMainGenerationEndedAt = Date.now() - BODY_GENERATING_FLAG_GRACE_MS;
    releaseToolAgentRegistrations();
    generationStopRequested = false;
    clearMissedGenerationEndRecoveryCheck();
    clearInitialGenerationToast();
    queueLatestAssistantPostProcessingFromSnapshot();
    void flushDeferredPostProcessing();
    if (deferredPostProcessingQueue.size > 0) {
        scheduleDeferredPostProcessingFlush();
    }
    schedulePostGenerationRecoveryCheck();
    latestAssistantPostProcessingFallbackDeadline = Date.now() + LATEST_ASSISTANT_POST_PROCESSING_FALLBACK_WINDOW_MS;
    scheduleLatestAssistantPostProcessingFallback();
    return true;
}

function scheduleMissedGenerationEndRecoveryCheck(delayMs = MISSED_GENERATION_END_RECOVERY_MS) {
    if (!isGenerationInProgress || generationStopRequested) {
        return;
    }

    if (missedGenerationEndRecoveryTimeout) {
        clearTimeout(missedGenerationEndRecoveryTimeout);
    }

    missedGenerationEndRecoveryTimeout = setTimeout(() => {
        missedGenerationEndRecoveryTimeout = null;

        if (recoverMissedGenerationEnd('watchdog')) {
            return;
        }

        if (isGenerationInProgress && hasRecoverableAssistantPostProcessingCandidate()) {
            scheduleMissedGenerationEndRecoveryCheck();
        }
    }, delayMs);
}

function observePostGenerationRecoveryTargets() {
    if (!postGenerationRecoveryObserver) {
        return;
    }

    try {
        if (document.body) {
            postGenerationRecoveryObserver.observe(document.body, {
                attributes: true,
                attributeFilter: ['data-generating'],
            });
        }

        const chatElement = document.getElementById?.('chat') ?? document.querySelector?.('#chat');
        if (chatElement) {
            postGenerationRecoveryObserver.observe(chatElement, {
                childList: true,
                subtree: true,
            });
        }
    } catch (error) {
        console.warn('[InChatAgents] Could not start post-generation recovery observer:', error);
    }
}

function initPostGenerationRecoveryHooks() {
    if (postGenerationRecoveryHooksInitialized) {
        return;
    }

    postGenerationRecoveryHooksInitialized = true;
    const scheduleRecovery = () => {
        if (!recoverMissedGenerationEnd('event')) {
            scheduleMissedGenerationEndRecoveryCheck();
        }
        schedulePostGenerationRecoveryCheck();
    };
    const observeAndScheduleRecovery = () => {
        observePostGenerationRecoveryTargets();
        scheduleRecovery();
    };

    if (typeof MutationObserver === 'function') {
        try {
            postGenerationRecoveryObserver = new MutationObserver(scheduleRecovery);
            observePostGenerationRecoveryTargets();
        } catch (error) {
            console.warn('[InChatAgents] Could not start post-generation recovery observer:', error);
        }
    }

    if (typeof document.addEventListener === 'function') {
        document.addEventListener('visibilitychange', scheduleRecovery);
        document.addEventListener('DOMContentLoaded', observeAndScheduleRecovery);
    }

    const windowTarget = globalThis.window ?? globalThis;
    if (typeof windowTarget.addEventListener === 'function') {
        windowTarget.addEventListener('pageshow', scheduleRecovery);
        windowTarget.addEventListener('focus', scheduleRecovery);
    }
}

/**
 * The group member whose reply is being written or was written last, or null outside a group.
 * @returns {{avatar: string, narrator: boolean}|null}
 */
function getCurrentGroupSpeaker() {
    const context = getContext();
    if (!context?.groupId) {
        return null;
    }
    const group = context.groups?.find(item => item.id === context.groupId);
    const characters = context.characters ?? [];
    let character = characters[Number(context.characterId)];
    if (!character) {
        const avatar = chat[getLatestAssistantMessageIndex()]?.original_avatar;
        character = avatar ? characters.find(item => item?.avatar === avatar) : null;
    }
    return character?.avatar ? { avatar: character.avatar, narrator: getGroupMemberRole(group, character) === 'narrator' } : null;
}

/**
 * Checks whether an agent should activate this turn.
 * @param {import('./agent-store.js').InChatAgent} agent
 * @param {string} generationType
 * @returns {boolean}
 */
function shouldActivate(agent, generationType) {
    const conditions = agent.conditions;

    if (conditions.groupMembers && !groupMembersAllow(conditions.groupMembers, getCurrentGroupSpeaker())) {
        return false;
    }

    if (conditions.generationTypes?.length > 0 && !conditions.generationTypes.includes(generationType)) {
        return false;
    }

    if (conditions.triggerProbability < 100 && Math.random() * 100 > conditions.triggerProbability) {
        return false;
    }

    if (conditions.triggerKeywords?.length > 0) {
        const companion = isCompanionAgent(agent);
        const inGroup = Boolean(getContext()?.groupId);
        // In a group the last message is usually the previous member's reply.
        const userMessage = companion || inGroup ? getLatestUserMessage() : null;
        const triggerMessage = companion || inGroup
            ? String(userMessage?.mes ?? '')
            : String(chat[chat.length - 1]?.mes ?? '');
        const lowerMessage = triggerMessage.toLowerCase();
        const hasKeyword = conditions.triggerKeywords.some(keyword => companion
            ? companionTriggerMatches(keyword, triggerMessage)
            : lowerMessage.includes(String(keyword ?? '').toLowerCase()));
        if (!hasKeyword) {
            return false;
        }
        if (companion && inGroup && isGroupCompanionKeywordRepeat(agent, generationType, userMessage)) {
            return false;
        }
    }

    return true;
}

function getLatestAssistantMessageIndex() {
    for (let index = chat.length - 1; index >= 0; index--) {
        const message = chat[index];
        if (message && !message.is_user && !message.is_system) {
            return index;
        }
    }

    return -1;
}

function isGenerationAssistantCandidate(messageIndex, message) {
    if (!message || message.is_user || message.is_system) {
        return false;
    }

    if (messageIndex >= generationStartChatLength) {
        return true;
    }

    if (message === generationStartLastAssistantMessage) {
        return getMessageRevisionKey(message) !== generationStartLastAssistantRevision;
    }

    return generationStartLastAssistantIndex >= 0 &&
        messageIndex === generationStartLastAssistantIndex &&
        messageIndex === chat.length - 1;
}

function queueLatestAssistantPostProcessingFromSnapshot() {
    if (automaticGenerationSuppressed(getAgentGenerationContext())) return { queued: false, retry: false };
    if (postProcessingInvalidatedByChatChange || isCurrentGenerationChatStale()) {
        discardPostProcessingInvalidatedByChatChange();
        return { queued: false, retry: false };
    }

    if (clearStalePendingGenerationSnapshot() || !pendingGenerationSnapshot || generationStopRequested) {
        return { queued: false, retry: false };
    }

    const activationSnapshot = cloneActivationSnapshot(pendingGenerationSnapshot, pendingGenerationSnapshot.generationType);
    if (!isAssistantPostProcessingGenerationType(activationSnapshot.generationType)) {
        return { queued: false, retry: false };
    }

    if (activationSnapshot.activeAgentIds.length === 0) {
        return { queued: false, retry: false };
    }

    const messageIndex = getLatestAssistantMessageIndex();
    if (messageIndex < 0) {
        return { queued: false, retry: true };
    }

    const message = chat[messageIndex];
    if (messageAutomaticGenerationSuppressed(message)) return { queued: false, retry: false };
    if (!isGenerationAssistantCandidate(messageIndex, message)) {
        return { queued: false, retry: true };
    }

    if (wasStreamingMessageStopped(messageIndex)) {
        return { queued: false, retry: false };
    }

    const record = claimPendingInterceptRunsForMessage(message);
    const resolvedSnapshot = record.snapshot
        ? cloneActivationSnapshot(record.snapshot, record.snapshot.generationType)
        : activationSnapshot;
    const runKey = getPostProcessingRunKey(message, resolvedSnapshot.generationType, resolvedSnapshot);
    const indexRunKey = getPostProcessingIndexRunKey(message, messageIndex, resolvedSnapshot.generationType, resolvedSnapshot);

    if (hasProcessedPostProcessingRun(message, runKey, messageIndex, indexRunKey)) {
        return { queued: false, retry: false };
    }

    ensureMessageRegexSnapshot(messageIndex, resolvedSnapshot.generationType, resolvedSnapshot);
    deferPostProcessing(messageIndex, resolvedSnapshot.generationType, resolvedSnapshot);
    return { queued: true, retry: false };
}

function buildActivationSnapshot(generationType) {
    const normalizedGenerationType = normalizeGenerationType(generationType);
    const chatId = getCurrentSnapshotChatId();
    if (!areAgentsGloballyEnabled()) {
        return {
            generationType: normalizedGenerationType,
            activeAgentIds: [],
            chatId,
        };
    }

    const activeAgents = getEnabledAgents().filter(agent => shouldActivate(agent, normalizedGenerationType));

    return {
        generationType: normalizedGenerationType,
        activeAgentIds: activeAgents.map(agent => agent.id),
        chatId,
    };
}

function getSnapshotAgents(snapshot) {
    if (!snapshot || !Array.isArray(snapshot.activeAgentIds)) {
        return [];
    }

    return snapshot.activeAgentIds
        .map(id => getAgentById(id))
        .filter(agent => agent && isAgentRuntimeAllowed(agent));
}

function getActiveAgentsForMessage(generationType, activationSnapshot = null) {
    const snapshot = activationSnapshot ?? pendingGenerationSnapshot ?? buildActivationSnapshot(generationType);
    return getSnapshotAgents(snapshot);
}

export function buildPromptDynamicMacros(messageText = '', message = null, agent = null, generationType = 'normal') {
    const normalizedGenerationType = normalizeGenerationType(generationType);
    const assistantName = String(message?.name ?? '').trim();
    const agentName = String(agent?.name ?? '').trim();

    return {
        currentMessage: messageText,
        lastMessage: messageText,
        latestMessage: messageText,
        response: messageText,
        currentResponse: messageText,
        latestResponse: messageText,
        assistantMessage: messageText,
        assistantName,
        agentName,
        generationType: normalizedGenerationType,
        lengthTarget: getAgentLengthTarget(agent),
        targetLanguage: getAgentTargetLanguage(agent),
        ...buildBrowserAgentContextMacros(agent, message, generationType),
    };
}

/**
 * Who speaks in the group turn a reply belongs to, for the turn macros.
 * A reply written outside a recorded turn counts as a turn of one.
 * @param {string} chatId
 * @param {object|null} message
 * @returns {{speakers: string[], index: number, whisperTargets: string[], directorReason: string}|null}
 */
function getBrowserGroupTurn(chatId, message) {
    if (!message) {
        const turn = isGroupTurnOpen() ? getGroupTurn() : null;
        return turn && turn.index >= 0 && String(chatId ?? '') === turn.chatId
            ? { speakers: turn.speakers.map(speaker => speaker.name), index: turn.index, whisperTargets: turn.whisperTargets, directorReason: turn.directorReason }
            : null;
    }
    if (message.is_user || message.is_system) {
        return null;
    }
    const recorded = groupTurnForMessage({ chatId, messageIndex: chat.indexOf(message), avatar: message.original_avatar });
    return recorded ?? (message.name ? { speakers: [String(message.name)], index: 0, whisperTargets: [], directorReason: '' } : null);
}

function buildBrowserAgentContextMacros(agent, message = null, generationType = 'normal') {
    const context = getContext?.() ?? {};
    const group = context.groupId ? context.groups?.find(item => item.id === context.groupId) : null;
    const groupCards = group && usesGroupCardsMacro(agent?.prompt)
        ? captureGroupCards(describeGroupCardMembers(group, avatar => context.characters?.find(character => character.avatar === avatar), chat_metadata))
        : null;
    const chatId = getCurrentChatId();
    const groupTurn = group ? getBrowserGroupTurn(chatId, message) : null;
    const rules = readGroupSceneRules(chat_metadata, chat);
    const restricted = chat.some(source => !canGroupTargetSee(source, message, rules));
    // Memories recalled for one speaker's view go only to an Agent writing for that same view.
    const viewers = restricted ? groupTargetViewers(message) ?? getGroupPromptViewers() : null;
    const preparedMemory = getPreparedMewmoryContext(chatId);
    const memory = preparedMemory && sameGroupViewers(preparedMemory.viewers ?? null, viewers) ? preparedMemory : null;
    // Companions write after the reply, so they cannot copy memory into the main prompt.
    if (memory && !isCompanionAgent(agent) && ['full-mewmory', 'mewmory-facts', 'mewmory-interview'].some(name => usesAgentMacro(agent?.prompt, name))) memory.mewmoryMacrosUsed = true;
    const trackers = !restricted && usesAgentMacro(agent?.prompt, TRACKER_STATE_MACRO) ? captureTrackerState(getEnabledAgents(), chat_metadata) : null;
    const secretsTrackers = !restricted && usesAgentMacro(agent?.prompt, SECRETS_TRACKER_MACRO) ? captureSecretsTrackerState(getEnabledAgents(), chat_metadata) : null;
    const messageIndex = message ? chat.indexOf(message) : -1;
    const continuityNotes = usesAgentMacro(agent?.prompt, CONTINUITY_NOTES_MACRO)
        ? latestContinuityNotes(filterGroupTargetMessages(messageIndex >= 0 ? chat.slice(0, messageIndex) : chat, message, rules), getEnabledAgents()) : '';
    const continuityCorrections = message && usesAgentMacro(agent?.prompt, CONTINUITY_CORRECTIONS_MACRO)
        ? buildContinuityCorrectionsText(continuityCorrectionsFromRuns(getAgentExtraValue(message, PROMPT_RUNS_EXTRA_KEY), getEnabledAgents())) : '';
    const presetPrompts = context.mainApi === 'openai' && usesAgentMacro(agent?.prompt, PRESET_PROMPTS_MACRO)
        ? getPreparedPresetPrompts(chatId, generationType) ?? capturePresetPrompts(context.chatCompletionSettings, generationType) : null;
    const extensionAuthorsNote = context.extensionPrompts?.[AUTHORS_NOTE_PROMPT_KEY]?.value;
    const activeGroup = context.groupId && Array.isArray(context.groups)
        ? context.groups.find(group => String(group?.id ?? '') === String(context.groupId))
        : null;
    const hasCharacterId = context.characterId !== undefined && context.characterId !== null && context.characterId !== '';
    const authorsNote = typeof extensionAuthorsNote === 'string'
        ? extensionAuthorsNote
        : resolveActiveAuthorsNote({
            chatMetadata: chat_metadata,
            noteSettings: extension_settings?.note,
            groupId: context.groupId || '',
            characterAvatar: (!context.groupId && hasCharacterId ? context.characters?.[context.characterId]?.avatar : '')
                || message?.original_avatar
                || '',
            groupAvatars: context.groupId
                ? [message?.original_avatar, ...(Array.isArray(activeGroup?.members) ? activeGroup.members : [])].filter(Boolean)
                : [],
            memberAvatars: activeGroup ? groupContextMembers(chat_metadata, activeGroup, [message?.original_avatar].filter(Boolean)) : [],
            personaAvatar: context.userAvatar || '',
            userMessages: (messageIndex >= 0 ? chat.slice(0, messageIndex + 1) : chat).filter(item => item?.is_user).length,
        });
    return {
        ...buildAgentContextMacros({ mewmory: memory, groupCards, groupTurn, userName: context.name1, charName: context.name2,
            lore: restricted ? '' : getPreparedActiveLore(chatId), authorsNote, trackers, secretsTrackers, continuityNotes, presetPrompts }),
        [CONTINUITY_CORRECTIONS_MACRO]: continuityCorrections,
    };
}

function updateMessageRegexSnapshot(message, activeAgents, generationType) {
    message.extra ??= {};
    const inlineAgents = activeAgents.filter(agent => !isCompanionAgent(agent) && isAgentRuntimeAllowed(agent));
    const regexScriptRefs = inlineAgents.flatMap(agent => {
        const scripts = getAgentRegexScripts(agent);
        cacheAgentRegexScripts(agent?.id, scripts);
        return buildRegexScriptRefsForAgent(agent?.id, scripts);
    });

    if (regexScriptRefs.length === 0) {
        if (hasAgentExtraValue(message, MESSAGE_EXTRA_KEY)) {
            deleteAgentExtraValue(message, MESSAGE_EXTRA_KEY);
            return true;
        }

        return false;
    }

    const previousSnapshot = getAgentExtraValue(message, MESSAGE_EXTRA_KEY);
    const nextSnapshot = {
        activeAgentIds: inlineAgents.map(agent => agent.id),
        generationType: normalizeGenerationType(generationType),
        regexScriptRefs,
        edited: Boolean(previousSnapshot?.edited),
    };

    const previousComparable = previousSnapshot
        ? {
            activeAgentIds: previousSnapshot.activeAgentIds,
            generationType: previousSnapshot.generationType,
            regexScriptRefs: previousSnapshot.regexScriptRefs,
            edited: Boolean(previousSnapshot.edited),
        }
        : null;

    if (JSON.stringify(previousComparable) === JSON.stringify(nextSnapshot)) {
        return false;
    }

    setAgentExtraValue(message, MESSAGE_EXTRA_KEY, nextSnapshot);
    return true;
}

function ensureMessageRegexSnapshot(messageIndex, generationType, activationSnapshot = null, options = {}) {
    const { refresh = true, save = true } = options;
    if (!isAssistantPostProcessingGenerationType(activationSnapshot?.generationType ?? generationType)) {
        return false;
    }

    const numericMessageIndex = Number(messageIndex);
    if (!Number.isInteger(numericMessageIndex)) {
        return false;
    }

    const message = chat[numericMessageIndex];
    if (!message || message.is_user || message.is_system) {
        return false;
    }

    const resolvedActivationSnapshot = activationSnapshot
        ? cloneActivationSnapshot(activationSnapshot, generationType)
        : getDeferredActivationSnapshot(generationType);
    const activeAgents = getActiveAgentsForMessage(generationType, resolvedActivationSnapshot);

    if (!updateMessageRegexSnapshot(message, activeAgents, generationType)) {
        if (save && pendingRegexSnapshotSaves.has(message)) {
            pendingRegexSnapshotSaves.delete(message);
            saveChatDebouncedForAgent();
        }

        return false;
    }

    if (save) {
        pendingRegexSnapshotSaves.delete(message);
        saveChatDebouncedForAgent();
    } else {
        pendingRegexSnapshotSaves.add(message);
    }

    if (refresh) {
        scheduleMessageRefresh(numericMessageIndex, message, { deferBackup: shouldDeferAgentRegularBackup(), skipReloadFallback: true });
    }

    return true;
}

function isRegexRefreshAgentCandidate(agent, generationType, { respectGenerationTypes = true } = {}) {
    if (!agent || !isAgentRuntimeAllowed(agent) || isCompanionAgent(agent) || getAgentRegexScripts(agent).length === 0) {
        return false;
    }

    if (!respectGenerationTypes) {
        return true;
    }

    const normalizedGenerationType = normalizeGenerationType(generationType);
    const generationTypes = agent.conditions?.generationTypes;
    return !Array.isArray(generationTypes)
        || generationTypes.length === 0
        || generationTypes.includes(normalizedGenerationType);
}

function getRegexSnapshotRefreshAgents(message, agentId, generationType, { includeForcedAgent = false, respectGenerationTypes = true } = {}) {
    const enabledAgentsById = new Map(getEnabledAgents().map(agent => [agent.id, agent]));
    const previousSnapshot = getAgentExtraValue(message, MESSAGE_EXTRA_KEY);
    const agentIds = new Set(Array.isArray(previousSnapshot?.activeAgentIds) ? previousSnapshot.activeAgentIds : []);

    if (agentId) {
        agentIds.add(agentId);
    }

    const refreshAgents = [];
    for (const id of agentIds) {
        let agent = enabledAgentsById.get(id);

        if (!agent && includeForcedAgent && id === agentId) {
            agent = getAgentById(id);
        }

        if (isRegexRefreshAgentCandidate(agent, generationType, { respectGenerationTypes })) {
            refreshAgents.push(agent);
        }
    }

    return refreshAgents;
}

function refreshRegexSnapshotForAgentOnMessage(agentId, messageIndex, options = {}) {
    const {
        generationType = 'normal',
        includeForcedAgent = false,
        refresh = true,
        respectGenerationTypes = true,
        save = true,
        markPendingSave = !save,
    } = options;
    const normalizedGenerationType = normalizeGenerationType(generationType);
    if (!isAssistantPostProcessingGenerationType(normalizedGenerationType)) {
        return false;
    }

    const numericMessageIndex = Number(messageIndex);
    if (!Number.isInteger(numericMessageIndex)) {
        return false;
    }

    const message = chat[numericMessageIndex];
    if (!message || message.is_user || message.is_system) {
        return false;
    }

    const activeAgents = getRegexSnapshotRefreshAgents(message, agentId, normalizedGenerationType, {
        includeForcedAgent,
        respectGenerationTypes,
    });

    if (!updateMessageRegexSnapshot(message, activeAgents, normalizedGenerationType)) {
        return false;
    }

    if (save) {
        pendingRegexSnapshotSaves.delete(message);
        saveChatDebouncedForAgent();
    } else if (markPendingSave) {
        pendingRegexSnapshotSaves.add(message);
    }

    if (refresh) {
        scheduleMessageRefresh(numericMessageIndex, message, { deferBackup: shouldDeferAgentRegularBackup(), skipReloadFallback: true });
    }

    return true;
}

export function refreshRegexSnapshotsForAgent(agentId, { generationType = 'normal' } = {}) {
    let refreshed = 0;
    for (let messageIndex = 0; messageIndex < chat.length; messageIndex++) {
        if (refreshRegexSnapshotForAgentOnMessage(agentId, messageIndex, {
            generationType,
            markPendingSave: false,
            save: false,
        })) {
            refreshed++;
        }
    }

    if (refreshed > 0) {
        saveChatDebouncedForAgent();
    }

    return refreshed;
}

export function resolveAgentConnectionProfile(agent) {
    const trackerRepairProfile = isTrackerRepairRunAgent(agent) ? getTrackerRepairConnectionProfile(getGlobalSettings()) : '';
    if (trackerRepairProfile) return trackerRepairProfile;
    const profile = getCompanionReferenceIds(agent).includes('tpl-expressions-agent')
        ? resolveExpressionsAgentProfile(agent, extension_settings)
        : agent?.connectionProfile;
    return isCompanionAgent(agent)
        ? resolveCompanionConnectionProfile(profile)
        : resolveConnectionProfile(profile);
}

function getPromptTransformAgents(activeAgents) {
    return activeAgents.filter(agent =>
        !isCompanionAgent(agent) &&
        (agent.phase === 'post' || agent.phase === 'both') &&
        agent.postProcess?.promptTransformEnabled &&
        String(agent.prompt ?? '').trim(),
    );
}

function getPromptTransformAgentsForMessage(activeAgents, generationType) {
    if (isGreetingGenerationType(generationType)) {
        // Greeting messages should remain untouched by prompt-based rewrites/appends.
        return [];
    }

    if (isImpersonateGenerationType(generationType)) {
        return [];
    }

    return getPromptTransformAgents(activeAgents);
}

function agentOptedIntoImpersonatePasses(agent) {
    if (agent?.conditions?.runOnImpersonate) {
        return true;
    }

    const sourceTemplateId = String(agent?.sourceTemplateId ?? '').trim();
    return IMPERSONATE_PROMPT_TRANSFORM_TEMPLATE_IDS.has(sourceTemplateId);
}

function getPromptTransformAgentsForImpersonate(activeAgents) {
    return getPromptTransformAgents(activeAgents).filter(agentOptedIntoImpersonatePasses);
}

function getRegexAgentsForImpersonate(activeAgents) {
    return activeAgents.filter(agent =>
        !isCompanionAgent(agent) &&
        !isToolAgent(agent) &&
        agentOptedIntoImpersonatePasses(agent) &&
        getAgentRegexScripts(agent).length > 0,
    );
}

/**
 * Applies the given agents' ST-style regex scripts directly to a plain text value
 * (impersonation composer text or a companion result), outside the message
 * regex-snapshot display pipeline. Runs the display-mode pass first so the common
 * markdownOnly scripts apply, then the raw-text pass for scripts with both mode
 * flags off.
 * @param {object[]} agents
 * @param {string} text
 * @param {{ characterOverride?: string, includeDisplay?: boolean, isEdit?: boolean }} [options]
 * @returns {string}
 */
function applyAgentRegexScriptsToText(agents, text, { characterOverride = '', includeDisplay = true, isEdit = false } = {}) {
    let output = String(text ?? '');
    if (!output) {
        return output;
    }

    const baseOptions = {
        characterOverride,
        isEdit,
        substituteParamsFn: substituteParams,
        substituteParamsExtendedFn: substituteParamsExtended,
    };

    for (const agent of agents) {
        if (isCompanionAgent(agent) || isToolAgent(agent) || !isAgentRuntimeAllowed(agent)) {
            continue;
        }
        const scripts = getAgentRegexScripts(agent);
        if (scripts.length === 0) {
            continue;
        }

        let diagnosticHandle = null;
        try { diagnosticHandle = globalThis.NeconyanCrashDiagnostics?.beginAgent?.({ id: agent.id, sourceTemplateId: agent.sourceTemplateId, phase: 'regex' }); } catch { /* Optional diagnostics. */ }
        try {
            if (includeDisplay) output = applyRegexScriptList(output, scripts, AGENT_REGEX_PLACEMENT.AI_OUTPUT, { ...baseOptions, isMarkdown: true });
            output = applyRegexScriptList(output, scripts, AGENT_REGEX_PLACEMENT.AI_OUTPUT, baseOptions);
        } finally { try { globalThis.NeconyanCrashDiagnostics?.endAgent?.(diagnosticHandle); } catch { /* Optional diagnostics. */ } }
    }

    return output;
}

function companionOutputPassTargetsCompanion(agent, companionReferenceIdSet) {
    const targetIds = Array.isArray(agent?.conditions?.companionOutputTargetAgentIds)
        ? agent.conditions.companionOutputTargetAgentIds.map(id => String(id ?? '').trim().toLowerCase()).filter(Boolean)
        : [];

    if (targetIds.length === 0) {
        return true;
    }

    return targetIds.some(id => companionReferenceIdSet.has(id));
}

function getCompanionOutputPostPassAgents(companionAgent) {
    if (!areAgentsGloballyEnabled()) {
        return [];
    }

    const companionReferenceIdSet = new Set(getCompanionReferenceIds(companionAgent).map(id => id.toLowerCase()));

    return getEnabledAgents().filter(agent =>
        agent.id !== companionAgent?.id &&
        !isCompanionAgent(agent) &&
        !isToolAgent(agent) &&
        agent?.conditions?.runOnCompanionOutputs &&
        companionOutputPassTargetsCompanion(agent, companionReferenceIdSet),
    );
}

function getPreGenerationInterceptAgents(activeAgents) {
    return activeAgents.filter(agent =>
        !isToolAgent(agent) &&
        !isCompanionAgent(agent) &&
        (agent.phase === 'pre' || agent.phase === 'both') &&
        agent.preProcess?.mode === 'intercept' &&
        agent.preProcess?.interceptTiming !== POST_MAIN_GENERATION_INTERCEPT_TIMING &&
        String(agent.prompt ?? '').trim(),
    ).sort((a, b) => Number(a?.injection?.order ?? 100) - Number(b?.injection?.order ?? 100));
}

function getPostMainGenerationInterceptAgents(activeAgents) {
    return activeAgents.filter(agent =>
        !isToolAgent(agent) &&
        !isCompanionAgent(agent) &&
        (agent.phase === 'pre' || agent.phase === 'both') &&
        agent.preProcess?.mode === 'intercept' &&
        agent.preProcess?.interceptTiming === POST_MAIN_GENERATION_INTERCEPT_TIMING &&
        String(agent.prompt ?? '').trim(),
    ).sort((a, b) => Number(a?.injection?.order ?? 100) - Number(b?.injection?.order ?? 100));
}

function describePromptTransformMode(mode) {
    return mode === 'append' ? 'prompt append' : 'prompt rewrite';
}

// The connection a notice names. Empty for the main model.
function getPromptTransformProfileName(profileId = '', runner = '') {
    return runner !== 'main' && profileId ? getConnectionProfileDisplayName(profileId) : '';
}

function describePromptTransformRunning(kind, applyMode, mode, profileId) {
    if (kind === 'preIntercept') {
        return applyMode === 'wrap' ? t`Running pre-generation wrap intercept...`
            : applyMode === 'patch' ? t`Running pre-generation patch intercept...`
                : t`Running pre-generation replace intercept...`;
    }
    if (kind === 'postMainIntercept') {
        return applyMode === 'wrap' ? t`Running post-main wrap intercept...`
            : applyMode === 'patch' ? t`Running post-main patch intercept...`
                : t`Running post-main replace intercept...`;
    }
    const profile = getPromptTransformProfileName(profileId);
    if (mode === 'append') {
        return profile ? t`Running prompt append via profile "${profile}"...` : t`Running prompt append via the main model...`;
    }
    return profile ? t`Running prompt rewrite via profile "${profile}"...` : t`Running prompt rewrite via the main model...`;
}

function describePromptTransformEmpty({ mode, profileId, runner }) {
    const profile = getPromptTransformProfileName(profileId, runner);
    if (mode === 'append') {
        return profile ? t`prompt append ran via profile "${profile}" but returned an empty response.` : t`prompt append ran via the main model but returned an empty response.`;
    }
    return profile ? t`prompt rewrite ran via profile "${profile}" but returned an empty response.` : t`prompt rewrite ran via the main model but returned an empty response.`;
}

function describePromptTransformFailure({ mode, profileId, runner, error }) {
    const profile = getPromptTransformProfileName(profileId, runner);
    if (!error) {
        if (mode === 'append') return profile ? t`prompt append failed via profile "${profile}".` : t`prompt append failed via the main model.`;
        return profile ? t`prompt rewrite failed via profile "${profile}".` : t`prompt rewrite failed via the main model.`;
    }
    const reason = shownError(error);
    if (mode === 'append') return profile ? t`prompt append failed via profile "${profile}": ${reason}` : t`prompt append failed via the main model: ${reason}`;
    return profile ? t`prompt rewrite failed via profile "${profile}": ${reason}` : t`prompt rewrite failed via the main model: ${reason}`;
}

function shouldShowPromptTransformNotifications(agent) {
    return Boolean(
        getGlobalSettings()?.promptTransformShowNotifications &&
        agent?.postProcess?.promptTransformEnabled &&
        agent?.postProcess?.promptTransformShowNotifications,
    );
}

function shouldShowPreInterceptNotifications(agent) {
    return Boolean(
        getGlobalSettings()?.promptTransformShowNotifications &&
        agent?.preProcess?.mode === 'intercept',
    );
}

function shouldShowPostMainInterceptMessageFirst() {
    return getGlobalSettings()?.postMainInterceptShowMessageFirst !== false;
}

function isGuardedRefusal(outputText, originalText) {
    return getGlobalSettings()?.promptTransformRefusalGuard !== false && isLikelyPromptTransformRefusal(outputText, originalText);
}

function shouldSkipAgentsForRefusedReply(replyText) {
    return getGlobalSettings()?.promptTransformRefusalGuard !== false && isLikelyMainReplyRefusal(replyText);
}

function describePromptTransformTarget(profileId = '', runner = '') {
    if (runner === 'main') {
        return 'the main model';
    }

    if (profileId) {
        return `profile "${getConnectionProfileDisplayName(profileId)}"`;
    }

    return 'the main model';
}

function getPromptTransformProfileLabel(profileId = '') {
    return profileId ? getConnectionProfileDisplayName(profileId) : 'Main model';
}

/**
 * Resolves the model a request on this connection uses: the override or the profile's model for a saved
 * profile, otherwise the model selected for the main connection.
 *
 * @param {string} [profileId] - Saved connection profile id, empty for the main connection.
 * @param {string} [modelOverride] - Agent model override, only applied to saved profiles.
 * @returns {string} Model id, empty when unknown
 */
export function getPromptTransformRequestModel(profileId = '', modelOverride = '') {
    if (profileId) {
        return String(modelOverride ?? '').trim() || getConnectionProfileModelName(profileId);
    }

    try {
        return String(getGeneratingModel() ?? '').trim();
    } catch {
        return '';
    }
}

function getPromptTransformModelLabel(profileId = '', model = '') {
    if (!profileId) {
        return model || getPromptTransformProfileLabel(profileId);
    }

    const profileLabel = getConnectionProfileDisplayName(profileId);
    if (model && profileLabel) {
        return `${model} (${profileLabel})`;
    }

    return model || profileLabel || getPromptTransformProfileLabel(profileId);
}

function getPromptTransformRunMetadata(agent, profileId = '', model = getPromptTransformRequestModel(profileId, agent?.modelOverride)) {
    const resolvedModel = String(model ?? '').trim();
    return {
        order: Number(agent?.injection?.order ?? 0),
        profileLabel: getPromptTransformProfileLabel(profileId),
        modelLabel: getPromptTransformModelLabel(profileId, resolvedModel),
        model: resolvedModel,
    };
}

function showPromptTransformRunningToast(agent, mode, profileId = '', options = {}) {
    const agentName = agent?.name || 'In-Chat Agent';
    const metadata = getPromptTransformRunMetadata(agent, profileId);
    const cancelButtonClass = 'ica--toast-cancel-agent';
    const kind = ['preIntercept', 'postMainIntercept'].includes(String(options?.kind))
        ? String(options.kind)
        : 'postGen';
    const applyMode = ['wrap', 'patch'].includes(String(options?.applyMode))
        ? String(options.applyMode)
        : 'replace';
    const skipChanges = Boolean(options?.skipChanges && kind === 'postMainIntercept');
    const cancelHandler = typeof options?.onCancel === 'function'
        ? options.onCancel
        : cancelAgentGeneration;
    const runningLabel = skipChanges
        ? 'Generating main output for pre-generation intercept'
        : describePromptTransformRunning(kind, applyMode, mode, profileId);
    const cancelLabel = skipChanges ? 'Skip changes' : 'Cancel Agent';
    const messageHtml = `
        <div>${escapeToastHtml(runningLabel)}</div>
        <div>${escapeToastHtml(`Order ${metadata.order} | Model: ${describeAgentRunModel(metadata) || 'Current model'}`)}</div>
        <button type="button" class="menu_button menu_button_icon caution ${cancelButtonClass}">
            <i class="fa-solid fa-stop"></i>
            <span>${escapeToastHtml(cancelLabel)}</span>
        </button>
    `;

    const dismissDelay = kind === 'postGen' ? POST_GEN_RUNNING_TOAST_TIMEOUT_MS : 0;
    let toast = null;
    toast = toastr.info(messageHtml, escapeToastHtml(agentName), {
        timeOut: dismissDelay,
        extendedTimeOut: dismissDelay,
        tapToDismiss: false,
        closeButton: true,
        escapeHtml: false,
        onHidden() {
            if (toast) {
                activePromptTransformToasts.delete(toast);
            }
        },
        onShown() {
            const toastElement = this instanceof HTMLElement ? this : this?.[0];
            const cancelButton = toastElement?.querySelector?.(`.${cancelButtonClass}`);
            cancelButton?.addEventListener('click', event => {
                event.preventDefault();
                event.stopPropagation();
                cancelHandler();
            });
        },
    });

    if (toast) {
        activePromptTransformToasts.add(toast);
    }

    return toast;
}

function clearPromptTransformRunningToast(toast) {
    if (!toast) {
        return;
    }

    activePromptTransformToasts.delete(toast);
    toastr.clear(toast, { force: true });
}

function clearAllPromptTransformRunningToasts() {
    for (const toast of activePromptTransformToasts) {
        toastr.clear(toast, { force: true });
    }

    activePromptTransformToasts.clear();

    $('.toast').filter((_, element) => {
        const title = $(element).find('.toast-title').text().trim();
        const message = $(element).find('.toast-message').text().trim();
        return $(element).find('.ica--toast-cancel-agent').length > 0 ||
            (title === 'In-Chat Agent' && /^Running (?:prompt (?:rewrite|append) via |pre-generation )/u.test(message));
    }).each((_, element) => toastr.clear($(element), { force: true }));
}

async function commitOpenEditorForMessage(messageIndex) {
    if (!Number.isInteger(Number(messageIndex))) {
        return;
    }

    const editorDoneButton = $(`.mes[mesid="${Number(messageIndex)}"] .mes_edit_done:visible`).first();
    if (!editorDoneButton.length) {
        return;
    }

    // Wait for every edit listener and the save, not just the click handler's first await.
    const { messageEditDone } = await import('../../../script.js');
    await messageEditDone(editorDoneButton);
}

function syncPromptTransformMessageState(message, messageIndex) {
    if (!message || message.is_user || message.is_system) {
        return;
    }

    if (message.extra?.display_text) {
        delete message.extra.display_text;
    }

    syncAssistantMessageTextToSwipe(message);
}

async function syncPromptTransformMessageStateAsync(message, messageIndex) {
    const target = captureMessageTargetState(message);
    if (!isMessageTargetCurrent(message, target, messageIndex)) return false;
    syncPromptTransformMessageState(message, messageIndex);

    if (!message || message.is_user || message.is_system) {
        return true;
    }

    try {
        await updateMessageTokenAccounting(message);
    } catch (error) {
        // Neconyan: token counting is bookkeeping. A tokenizer or provider hiccup here must not
        // abort the rest of post-processing, which would silently skip companion agents.
        console.warn('[InChatAgents] Token accounting failed; continuing agent work:', error);
    }
    if (!isMessageTargetCurrent(message, target, messageIndex)) return false;

    if (messageIndex === null || messageIndex === undefined || messageIndex === '') {
        return true;
    }

    const numericMessageIndex = Number(messageIndex);
    if (!Number.isInteger(numericMessageIndex)) {
        return true;
    }

    const messageElement = document.querySelector(`.mes[mesid="${numericMessageIndex}"]`);
    const context = getContext();
    if (messageElement && typeof context?.updateMessageMetaBadges === 'function') {
        context.updateMessageMetaBadges(messageElement, message);
    }
    return true;
}

function syncAssistantMessageStateToSwipe(message, messageIndex) {
    if (!message || message.is_user || message.is_system) {
        return;
    }

    ensureSwipes(message);

    if (typeof message.swipe_id === 'number' && Array.isArray(message.swipes) && typeof message.swipes[message.swipe_id] === 'string') {
        message.swipes[message.swipe_id] = message.mes;
    }

    syncMesToSwipe(messageIndex);
}

function showBlockedAgentNotice() {
    toastr.warning(t`The provider blocked an Agent request. The reply was kept and this pass will not retry automatically.`, 'In-Chat Agents');
}

function showRefusedReplyAgentNotice(activeAgents, generationType) {
    const hasAfterReplyAgents = activeAgents.some(agent => isAgentRuntimeAllowed(agent) && (
        isCompanionAgent(agent)
        || (!isImpersonateGenerationType(generationType) && agent.postProcess?.enabled && agent.postProcess.type !== 'regex')
    ))
        || getPromptTransformAgentsForMessage(activeAgents, generationType).length > 0
        || getPostMainGenerationInterceptAgents(activeAgents).length > 0;
    if (hasAfterReplyAgents) {
        toastr.info(t`The reply looks like a refusal, so Agents did not run on it.`, 'In-Chat Agents');
    }
}

function showPromptTransformResultToast(agent, result) {
    const agentName = agent?.name || result?.agentName || 'In-Chat Agent';

    switch (result?.status) {
        case 'changed':
            toastr.success('', agentName, { timeOut: 5000 });
            break;
        case 'unchanged':
            toastr.info('no change', agentName, { timeOut: 5000 });
            break;
        case 'empty-response': {
            toastr.warning(describePromptTransformEmpty(result), agentName, {
                timeOut: 7000,
                extendedTimeOut: 10000,
            });
            break;
        }
        case 'error': {
            if (result?.code === 'GENERATION_BLOCKED') {
                toastr.error(t`The provider blocked this Agent request.`, agentName, { timeOut: 10000, extendedTimeOut: 12000 });
                break;
            }
            toastr.error(
                describePromptTransformFailure(result),
                agentName,
                {
                    timeOut: 10000,
                    extendedTimeOut: 12000,
                },
            );
            break;
        }
    }
}

function showAgentFailureSummaryToast(failures) {
    const names = failures.map(({ agent, result }) => agent?.name || result?.agentName || 'In-Chat Agent').join(', ');
    const reasons = new Set(failures.map(({ result }) => (result?.code === 'GENERATION_BLOCKED'
        ? t`The provider blocked this Agent request.`
        : String(result?.error ?? '').trim())));
    const [reason] = reasons;
    const detail = reasons.size === 1 && reason ? shownError(reason) : t`Check the connection each one uses, then try again.`;
    const summary = formatLocaleSlots(translate('Agents that failed (${0}): ${1}.', 'scoped.ica.failed_agents'), formatLocaleNumber(failures.length, getCurrentLocale()), names);
    const shown = toastr.error(`${summary} ${detail}`, 'In-Chat Agents', {
        timeOut: 10000,
        extendedTimeOut: 12000,
    });
    shown?.find?.('.toast-message').attr('data-i18n-ignore', '');
}

/**
 * Agents that run together report their failures as one toast once the pass ends.
 * `shown` remembers failures already reported for this reply, so a retry does not repeat them.
 */
function createAgentFailureNotices({ deferred = false, shown = null } = {}) {
    const pending = [];
    return {
        add(agent, result) {
            const key = JSON.stringify([agent?.id ?? result?.agentId ?? '', result?.code ?? '', result?.error ?? '']);
            if (shown?.has(key)) return;
            shown?.add(key);
            if (deferred) pending.push({ agent, result });
            else showPromptTransformResultToast(agent, result);
        },
        flush() {
            const failures = pending.splice(0);
            if (failures.length === 1) showPromptTransformResultToast(failures[0].agent, failures[0].result);
            else if (failures.length > 1) showAgentFailureSummaryToast(failures);
        },
    };
}

function updatePromptTransformRuns(message, runs) {
    message.extra ??= {};

    if (!Array.isArray(runs) || runs.length === 0) {
        if (hasAgentExtraValue(message, PROMPT_RUNS_EXTRA_KEY)) {
            deleteAgentExtraValue(message, PROMPT_RUNS_EXTRA_KEY);
            return true;
        }

        return false;
    }

    setAgentExtraValue(message, PROMPT_RUNS_EXTRA_KEY, runs.map(result => sanitizePromptTransformRunForStorage(result)));
    return true;
}

function updatePromptTransformHistory(message, run) {
    if (!message || !run || !run.changed) {
        return false;
    }

    const storedHistory = getAgentExtraValue(message, PROMPT_TRANSFORM_HISTORY_KEY);
    const history = getPromptTransformHistoryForText(storedHistory, run.beforeText);
    const nextEntry = {
        agentId: run.agentId,
        agentName: run.agentName,
        mode: run.mode,
        order: run.order,
        profileLabel: run.profileLabel,
        modelLabel: run.modelLabel,
        model: run.model,
        beforeText: normalizeContentText(run.beforeText),
        afterText: normalizeContentText(run.nextMessageText),
        timestamp: run.timestamp,
    };

    history.push(nextEntry);

    const scopedHistory = getPromptTransformHistoryForText(history, run.nextMessageText);
    if (!scopedHistory.includes(nextEntry)) {
        scopedHistory.length = 0;
        scopedHistory.push(nextEntry);
    }

    while (scopedHistory.length > MAX_TRANSFORM_HISTORY) {
        scopedHistory.shift();
    }

    setAgentExtraValue(message, PROMPT_TRANSFORM_HISTORY_KEY, scopedHistory);
    deleteAgentExtraValue(message, PROMPT_TRANSFORM_REDO_KEY);
    return true;
}

/**
 * Gives Trope Guard its single rewrite pass once every post-generation pass and the companion
 * stage have finished, so the rewrite starts from the committed reply and never races them.
 */
async function runTropeGuardRewriteStage({ message, messageIndex, activeAgents, generationType, isCurrent, cancelRevision, write }) {
    if (!companionRuntime?.runTropeGuardRewrite || !isCurrent()) return;
    try {
        await companionRuntime.runTropeGuardRewrite({
            message,
            messageIndex,
            activeAgents: activeAgents.filter(isAgentRuntimeAllowed),
            generationType,
            isCurrent,
            cancelRevision,
            commitText: async (text, { model = '' } = {}) => {
                if (!isCurrent()) return false;
                const beforeText = message.mes;
                if (!write(text)) return false;
                recordAppliedTransformation(message, beforeText, [{ changed: true, agentName: 'Trope Guard', model }], 'Trope Guard');
                if (!await syncPromptTransformMessageStateAsync(message, messageIndex) || !isCurrent()) return false;
                syncAssistantMessageStateToSwipe(message, messageIndex);
                saveChatDebouncedForAgent({ deferBackup: false });
                scheduleMessageRefresh(messageIndex, message, { deferBackup: true });
                return true;
            },
        });
    } catch (error) {
        console.warn('[InChatAgents] Trope Guard rewrite stage failed:', error);
    }
}

function recordAppliedTransformation(message, beforeText, runs, label = 'Agent post-processing') {
    const changedRuns = runs.filter(run => run.changed);
    const models = [...new Set(changedRuns.map(run => String(run.model ?? '').trim()).filter(Boolean))];
    return updatePromptTransformHistory(message, {
        ...changedRuns.at(-1),
        agentName: changedRuns.map(run => run.agentName).join(', ') || label,
        model: models.join(', '),
        beforeText,
        nextMessageText: message.mes,
        changed: beforeText !== message.mes,
        timestamp: new Date().toISOString(),
    });
}

function reconcileTrackerMetadata(agents = getEnabledAgents()) {
    let updates = 0;
    for (const agent of agents) {
        if (isCompanionAgent(agent) || !isAgentRuntimeAllowed(agent)
            || !agent.postProcess?.enabled || agent.postProcess.type !== 'extract') continue;
        const key = getTrackerMetadataKey(agent);
        if (!key) continue;
        let value = '';
        for (let index = chat.length - 1; index >= 0; index--) {
            const message = chat[index];
            if (!message || message.is_user || message.is_system) continue;
            value = getTrackerSavedValue(agent, message.mes);
            if (value) break;
        }
        if (writeTrackerMetadataValue(chat_metadata, key, value)) updates++;
    }
    return updates;
}

function shouldRefreshTransformHistoryUi(messageIndex, message) {
    const numericMessageIndex = Number(messageIndex);
    if (!Number.isInteger(numericMessageIndex) || !message || message.is_user || message.is_system) {
        return false;
    }

    const messageElement = document.querySelector(`.mes[mesid="${numericMessageIndex}"]`);
    return Boolean(messageElement && hasAgentDocumentHistory(message) && !messageElement.querySelector('.agent-transform-badge'));
}

// Dialogue Colors rewrites message text with <font> tags, often without an edit event,
// so colouring alone must not break the chain back to the agent rewrites.
function getTransformChainText(value) {
    return normalizeContentText(value)
        .replace(/<\/?font\b[^>]*>/gi, '')
        .replace(/\s*\[COLORS?:[^\]\n]*\]/gi, '')
        .replace(/&(?:quot|#34|#x22);/gi, '"')
        .replace(/&(?:apos|#39|#x27);/gi, '\'')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&amp;/gi, '&')
        .trim();
}

function getPromptTransformHistoryForText(history, currentText) {
    const entries = Array.isArray(history) ? history : [];
    const scopedHistory = [];
    let expectedAfterText = getTransformChainText(currentText);

    // Keep only the contiguous edit chain that produced the active message text.
    for (let i = entries.length - 1; i >= 0; i--) {
        const entry = entries[i];
        if (!entry || typeof entry !== 'object') {
            continue;
        }

        const afterText = getTransformChainText(entry.afterText);
        if (afterText !== expectedAfterText) {
            continue;
        }

        scopedHistory.unshift(entry);
        expectedAfterText = getTransformChainText(entry.beforeText);
    }

    return scopedHistory;
}

/**
 * Records an edit made outside the agents as its own history step, so the agent
 * rewrites before it stay attached to the message instead of disappearing.
 *
 * @param {object} message - Chat message that was just edited.
 * @returns {boolean} True when a step was added
 */
function linkExternalEditToTransformHistory(message, options = {}) {
    if (!message || message.is_user || message.is_system) {
        return false;
    }

    const targetText = Object.hasOwn(options, 'targetText') ? options.targetText : message?.mes;
    const storedHistory = getAgentExtraValue(message, PROMPT_TRANSFORM_HISTORY_KEY);
    const entries = Array.isArray(storedHistory) ? storedHistory.filter(entry => entry && typeof entry === 'object') : [];
    const lastEntry = entries.at(-1);
    if (!lastEntry || getPromptTransformHistoryForText(entries, targetText).length > 0) {
        return false;
    }

    // Editing back to an earlier version reads as an undo, not a new step.
    const currentText = getTransformChainText(targetText);
    if (entries.some(entry => getTransformChainText(entry.beforeText) === currentText)) {
        return false;
    }

    const history = getPromptTransformHistoryForText(entries, lastEntry.afterText);
    const stepEntry = {
        agentName: 'Edited',
        mode: 'edit',
        ...(options.agentName ? { agentName: options.agentName } : {}),
        ...(options.mode ? { mode: options.mode } : {}),
        beforeText: normalizeContentText(lastEntry.afterText),
        afterText: normalizeContentText(targetText),
        timestamp: new Date().toISOString(),
    };
    history.push(stepEntry);

    while (history.length > MAX_TRANSFORM_HISTORY) {
        history.shift();
    }

    setAgentExtraValue(message, PROMPT_TRANSFORM_HISTORY_KEY, history);
    const rerunProvenance = getRerunProvenance(message);
    if (rerunProvenance) {
        setRerunProvenance(message, {
            baselineText: getRerunPostGenerationBaselineText(message),
            resultText: targetText,
            generatedBlocks: rerunProvenance.generatedBlocks,
        });
    }
    return true;
}

export function getPromptTransformHistoryForMessage(message) {
    const storedHistory = getAgentExtraValue(message, PROMPT_TRANSFORM_HISTORY_KEY);
    return getPromptTransformHistoryForText(storedHistory, message?.mes);
}

function getPreGenerationInterceptHistoryFromValue(history) {
    return Array.isArray(history)
        ? history.filter(entry => entry && typeof entry === 'object')
        : [];
}

export function getPreGenerationInterceptHistoryForMessage(message) {
    return getPreGenerationInterceptHistoryFromValue(
        getAgentExtraValue(message, PRE_GENERATION_INTERCEPT_HISTORY_KEY),
    );
}

function hasAgentDocumentHistory(message) {
    return getPromptTransformHistoryForMessage(message).length > 0 ||
        getPreGenerationInterceptHistoryForMessage(message).length > 0;
}

function unwrapAssistantResponseWrapper(value) {
    let text = normalizeContentText(value);
    let previousText = null;
    let passCount = 0;

    while (text !== previousText && passCount < 8) {
        previousText = text;
        const match = text.match(ASSISTANT_RESPONSE_WRAPPER_RE);
        if (!match) {
            break;
        }

        text = match[1];
        passCount += 1;
    }

    return text;
}

function unwrapContextInterceptOutput(value = '') {
    let text = unwrapAssistantResponseWrapper(value);
    let previousText = null;
    let passCount = 0;

    while (text !== previousText && passCount < 8) {
        previousText = text;
        const match = text.match(CONTEXT_INTERCEPT_OUTPUT_RE);
        if (!match) {
            break;
        }

        text = match[1];
        passCount += 1;
    }

    return text;
}

function serializeChatContext(chatMessages) {
    return JSON.stringify(Array.isArray(chatMessages) ? chatMessages : [], null, 2);
}

function parseChatContext(value) {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed) || parsed.length === 0) {
        throw new Error(uiText('Intercepted chat context must be a non-empty JSON array of chat messages.'));
    }

    const allowedRoles = new Set(['system', 'user', 'assistant', 'tool']);
    const pendingCalls = new Set();
    const seenCalls = new Set();
    let hasUsableContent = false;
    for (const [index, message] of parsed.entries()) {
        if (!message || typeof message !== 'object' || Array.isArray(message)) {
            throw new Error(formatLocaleSlots(uiText('Intercepted chat message at index ${0} must be an object.'), index));
        }

        if (!allowedRoles.has(message.role)) {
            throw new Error(formatLocaleSlots(uiText('Intercepted chat message at index ${0} has an unsupported role.'), index));
        }

        const hasContent = typeof message.content === 'string' || (Array.isArray(message.content) && message.content.length > 0);
        const hasToolCalls = Array.isArray(message.tool_calls) && message.tool_calls.length > 0;
        if (!hasContent && !hasToolCalls) {
            throw new Error(formatLocaleSlots(uiText('Intercepted chat message at index ${0} must include content or tool_calls.'), index));
        }
        if (Array.isArray(message.content)) {
            for (const part of message.content) {
                const validPart = part && typeof part === 'object' && !Array.isArray(part) && (
                    (part.type === 'text' && typeof part.text === 'string')
                    || (['image_url', 'video_url'].includes(part.type) && typeof part[part.type]?.url === 'string' && part[part.type].url.trim())
                    || (part.type === 'input_audio' && typeof part.input_audio?.data === 'string' && typeof part.input_audio?.format === 'string')
                    || (part.type === 'file' && (typeof part.file?.file_id === 'string' || typeof part.file?.file_data === 'string'))
                );
                if (!validPart) throw new Error(formatLocaleSlots(uiText('Intercepted chat message at index ${0} has an invalid content part.'), index));
                hasUsableContent ||= part.type !== 'text' || Boolean(part.text.trim());
            }
        } else if (typeof message.content === 'string') {
            hasUsableContent ||= Boolean(message.content.trim());
        }
        if (message.role === 'tool') {
            if (typeof message.tool_call_id !== 'string' || !pendingCalls.delete(message.tool_call_id)) {
                throw new Error(formatLocaleSlots(uiText('Intercepted chat message at index ${0} has no matching tool call.'), index));
            }
        } else if (pendingCalls.size) {
            throw new Error(uiText('Intercepted chat context is missing a tool result.'));
        }
        if (message.tool_calls !== undefined) {
            if (message.role !== 'assistant' || !hasToolCalls) {
                throw new Error(formatLocaleSlots(uiText('Intercepted chat message at index ${0} has invalid tool_calls.'), index));
            }
            for (const call of message.tool_calls) {
                if (!call || typeof call.id !== 'string' || !call.id.trim() || seenCalls.has(call.id)
                    || call.type !== 'function' || typeof call.function?.name !== 'string' || !call.function.name.trim()
                    || typeof call.function.arguments !== 'string') {
                    throw new Error(formatLocaleSlots(uiText('Intercepted chat message at index ${0} has an invalid tool call.'), index));
                }
                pendingCalls.add(call.id);
                seenCalls.add(call.id);
            }
            hasUsableContent = true;
        }
    }
    if (!hasUsableContent || pendingCalls.size) throw new Error(uiText('Intercepted chat context is empty or missing a tool result.'));

    return parsed;
}

function buildPatchTaggedText(text, preProcess = {}) {
    const startTag = String(preProcess.patchStartTag ?? '').trim() || '<context_patch>';
    const endTag = String(preProcess.patchEndTag ?? '').trim() || '</context_patch>';
    return `${startTag}\n${text}\n${endTag}`;
}

function applyContextInterceptText(originalText, interceptText, preProcess = {}) {
    const outputText = unwrapContextInterceptOutput(interceptText);
    const applyMode = preProcess.applyMode === 'wrap' || preProcess.applyMode === 'patch'
        ? preProcess.applyMode
        : 'replace';

    if (applyMode === 'wrap') {
        const wrappedText = `${String(preProcess.wrapPrefix ?? '')}${outputText}${String(preProcess.wrapSuffix ?? '')}`;
        if (preProcess.wrapPosition === 'before') {
            return joinPromptTransformText(wrappedText, originalText);
        }

        return joinPromptTransformText(originalText, wrappedText);
    }

    if (applyMode === 'patch') {
        return joinPromptTransformText(originalText, buildPatchTaggedText(outputText, preProcess));
    }

    return outputText;
}

function getPromptTransformRecentChat(agent, message, messageIndex) {
    const limit = normalizePromptTransformContextMessages(agent?.postProcess?.promptTransformContextMessages);
    if (!limit || !Array.isArray(chat)) {
        return '';
    }

    let endIndex = Number.isInteger(messageIndex) && messageIndex >= 0 && messageIndex <= chat.length ? messageIndex : -1;
    if (endIndex < 0) {
        const foundIndex = message ? chat.indexOf(message) : -1;
        endIndex = foundIndex >= 0 ? foundIndex : chat.length;
    }

    return buildPromptTransformRecentChat(filterGroupTargetMessages(chat.slice(0, endIndex), message, readGroupSceneRules(chat_metadata, chat)), limit, unwrapAssistantResponseWrapper,
        { skipUserMessages: Boolean(agent?.postProcess?.promptTransformSkipUserMessages) });
}

function findPromptTransformSpeakerCard(context, message) {
    const characters = Array.isArray(context?.characters) ? context.characters : [];
    const avatar = String(message?.original_avatar ?? '').trim();
    const byAvatar = avatar ? characters.find(character => character?.avatar === avatar) : null;
    if (byAvatar) return byAvatar;
    if (context?.groupId !== undefined && context?.groupId !== null && context?.groupId !== '') {
        const group = (Array.isArray(context.groups) ? context.groups : []).find(item => String(item?.id) === String(context.groupId));
        const members = new Set(Array.isArray(group?.members) ? group.members : []);
        const name = String(message?.name ?? '').trim();
        return name ? characters.find(character => members.has(character?.avatar) && characterMatchesName(character, name)) ?? null : null;
    }
    return characters[Number(context?.characterId)] ?? null;
}

function getCharacterCardTexts(character) {
    return [character?.description ?? character?.data?.description, character?.personality ?? character?.data?.personality];
}

/**
 * The speaker's species notes for a Proofreader rewrite, read from that speaker's own card. A group reply never reads
 * the combined group card fields or {{description}}, which follow the open character rather than the speaker.
 */
function getPromptTransformCharacterContext(agent, message, generationType, mode) {
    if (!shouldIncludePromptTransformCharacterContext(agent, { mode, generationType })) return '';
    try {
        const context = getContext();
        const userName = getUserMessageName();
        const persona = { name: userName, label: 'user persona', texts: [context?.powerUserSettings?.persona_description] };
        const inGroup = context?.groupId !== undefined && context?.groupId !== null && context?.groupId !== '';
        let sources;
        let charName;
        if (isImpersonateGenerationType(generationType) || message?.is_user) {
            const partner = inGroup ? null : context?.characters?.[Number(context?.characterId)] ?? null;
            charName = String(partner?.name ?? '').trim();
            persona.label = 'speaker, user persona';
            sources = [persona, partner && { name: charName, label: 'character', texts: getCharacterCardTexts(partner) }];
        } else {
            const card = findPromptTransformSpeakerCard(context, message);
            if (!card) return '';
            charName = String(card.name ?? message?.name ?? '').trim();
            sources = [{ name: String(message?.name ?? '').trim() || charName, label: 'speaker', texts: getCharacterCardTexts(card) }, persona];
        }
        return formatPromptTransformCharacterContext(buildPromptTransformCharacterContext(sources.filter(Boolean), {
            resolve: text => resolveCharacterContextNames(text, { char: charName, user: userName }),
        }));
    } catch {
        return '';
    }
}

function buildPromptTransformMessages(agentPrompt, messageText, assistantName, generationType, mode, recentChat = '', characterContext = '') {
    const isImpersonate = isImpersonateGenerationType(generationType);
    const isCompanionOutput = normalizeGenerationType(generationType) === COMPANION_OUTPUT_GENERATION_TYPE;
    const targetLabel = isImpersonate
        ? 'generated impersonation text'
        : isCompanionOutput
            ? 'companion agent note'
            : 'assistant response';
    const originalLabel = isImpersonate
        ? 'original text'
        : isCompanionOutput
            ? 'original note'
            : 'original response';
    const contentLabel = isImpersonate ? 'text' : isCompanionOutput ? 'note' : 'response';
    const actionInstruction = mode === 'append'
        ? `Generate only the new content that should be appended after the ${targetLabel} according to the instructions above. Do not repeat, rewrite, summarize, or quote the original ${targetLabel}. Return only the appended content, with no labels or commentary unless the appended content itself requires them.`
        : `Rewrite the ${targetLabel} according to the instructions above. Return only the final rewritten ${targetLabel}. If no changes are needed, return the ${originalLabel} verbatim. Do not add commentary, labels, or code fences unless the ${contentLabel} itself requires them.`;
    const currentAssistantResponse = unwrapAssistantResponseWrapper(messageText);
    const responseLabel = isImpersonate
        ? 'Current generated impersonation text'
        : isCompanionOutput
            ? 'Current companion agent note'
            : 'Current assistant response';
    const recentChatSection = recentChat
        ? `Recent chat before this ${contentLabel}, oldest first. Read-only context: do not rewrite, repeat, or return it.\n<recent_chat>\n${recentChat}\n</recent_chat>\n\n`
        : '';

    return [
        {
            role: 'system',
            content: `${agentPrompt}\n\n${actionInstruction}`,
        },
        {
            role: 'user',
            content: `Assistant name: ${assistantName || 'Assistant'}\nGeneration type: ${generationType}\n\n${recentChatSection}${characterContext}${responseLabel}:\n<assistant_response>\n${currentAssistantResponse}\n</assistant_response>`,
        },
    ];
}

function buildContextInterceptMessages(agentPrompt, contextText, generationType, contextFormat, timing = PRE_GENERATION_INTERCEPT_TIMING, applyMode = 'replace') {
    // Wrap and patch keep the original and insert the result beside it, so asking for the whole context back only slows the request down.
    const addsText = applyMode === 'wrap' || applyMode === 'patch';
    if (timing === POST_MAIN_GENERATION_INTERCEPT_TIMING) {
        return [
            {
                role: 'system',
                content: addsText
                    ? `${agentPrompt}\n\nYou are adding to the assistant response after the main model generated it, before it is shown or saved. Return only the new text requested by the instructions above; it is placed beside the response. Do not repeat or quote the response. Do not add commentary, labels, or code fences unless they are part of the requested text.`
                    : `${agentPrompt}\n\nYou are modifying the assistant response after the main model generated it, before it is shown or saved. Return only the final assistant response requested by the instructions above. Do not add commentary, labels, or code fences unless they are part of the response itself. If no changes are needed, return the original response verbatim.`,
            },
            {
                role: 'user',
                content: `Generation type: ${generationType}\n\nMain model output:\n<assistant_response>\n${contextText}\n</assistant_response>`,
            },
        ];
    }

    const formatLabel = contextFormat === 'chat' ? 'JSON array of chat-completion messages' : 'plain text completion prompt';

    return [
        {
            role: 'system',
            content: addsText
                ? `${agentPrompt}\n\nYou are reading the complete outgoing context before the main model sees it. Return only the text requested by the instructions above; it is inserted into the context as a separate message. Do not repeat, quote, or return the context. Do not add commentary, labels, or code fences unless they are part of the requested text.`
                : `${agentPrompt}\n\nYou are modifying the complete outgoing context before the main model sees it. Return only the revised context content requested by the instructions above. Do not add commentary, labels, or code fences unless they are part of the context itself. If no changes are needed, return the original context content verbatim.`,
        },
        {
            role: 'user',
            content: `Generation type: ${generationType}\nContext format: ${formatLabel}\n\nOutgoing context:\n<context>\n${contextText}\n</context>`,
        },
    ];
}

function appendPromptTransformOutput(originalText, appendedText) {
    const baseText = unwrapAssistantResponseWrapper(originalText);
    const addition = unwrapAssistantResponseWrapper(appendedText).trim();

    if (!addition) {
        return baseText;
    }

    if (!baseText) {
        return addition;
    }

    if (baseText.endsWith('\n\n')) {
        return baseText + addition;
    }

    if (baseText.endsWith('\n')) {
        return `${baseText}\n${addition}`;
    }

    return `${baseText}\n\n${addition}`;
}

function joinPromptTransformText(leftText, rightText) {
    const left = unwrapAssistantResponseWrapper(leftText);
    const right = unwrapAssistantResponseWrapper(rightText);

    if (!left) {
        return right;
    }

    if (!right) {
        return left;
    }

    if (left.endsWith('\n\n') || right.startsWith('\n\n')) {
        return left + right;
    }

    if (left.endsWith('\n') || right.startsWith('\n')) {
        return `${left}\n${right}`;
    }

    return `${left}\n\n${right}`;
}

function shouldPrependPromptTransformOutput(agent, outputText = '') {
    const templateId = String(agent?.sourceTemplateId ?? '').trim();
    if (PREPEND_PROMPT_TRANSFORM_TEMPLATE_IDS.has(templateId)) {
        return true;
    }

    return PREPEND_PROMPT_TRANSFORM_TAG_RE.test(normalizeContentText(outputText));
}

function sanitizePromptTransformRunForStorage(result) {
    if (!result || typeof result !== 'object') {
        return result;
    }

    // Keep beforeText and nextMessageText for diff/undo — only strip raw outputText
    const storedResult = { ...result };
    delete storedResult.outputText;
    return storedResult;
}

function sanitizePreGenerationInterceptRunForStorage(result) {
    if (!result || typeof result !== 'object') {
        return result;
    }

    return {
        agentId: result.agentId,
        agentName: result.agentName,
        applyMode: result.applyMode,
        timing: result.timing === POST_MAIN_GENERATION_INTERCEPT_TIMING
            ? POST_MAIN_GENERATION_INTERCEPT_TIMING
            : PRE_GENERATION_INTERCEPT_TIMING,
        contextFormat: result.contextFormat,
        status: result.status,
        changed: Boolean(result.changed),
        beforeText: normalizeContentText(result.beforeText),
        afterText: normalizeContentText(result.afterText),
        outputText: normalizeContentText(result.outputText),
        profileId: result.profileId ?? '',
        runner: result.runner ?? '',
        role: result.role ?? '',
        timestamp: result.timestamp,
        error: result.error,
    };
}

/**
 * Intercept results belong to the generation (and chat) that produced them.
 * A result that settles after a newer generation started, or after a chat
 * change, must not be attached to whatever reply arrives next.
 * @param {{ chatId: string, runId: number, cancelRevision: number }} origin
 */
function isInterceptOriginCurrent(origin) {
    return Boolean(origin)
        && origin.runId === postProcessingGenerationRunId
        && origin.cancelRevision === agentGenerationCancelRevision
        && origin.chatId === getCurrentSnapshotChatId();
}

function getGenerationRecord(origin = getAgentGenerationContext(), create = false) {
    const key = JSON.stringify([origin.chatId, origin.runId, origin.cancelRevision]);
    if (!pendingGenerationRecords.has(key) && create) {
        pendingGenerationRecords.set(key, { key, origin, runs: [], snapshot: null });
        // Unclaimed replies from abandoned requests must not retain prompt text indefinitely.
        while (pendingGenerationRecords.size > 8) pendingGenerationRecords.delete(pendingGenerationRecords.keys().next().value);
    }
    return pendingGenerationRecords.get(key);
}

/** @type {WeakMap<object, object>} */
const claimedInterceptRunsByMessage = new WeakMap();

/**
 * Moves the pending intercept results onto the reply that just arrived, so a
 * later generation (for example the next group member) cannot clear or consume
 * them before this reply's deferred post-processing runs.
 * @param {object} message
 */
function claimPendingInterceptRunsForMessage(message, origin = getAgentGenerationContext()) {
    const currentSwipeId = message.swipe_id ?? 0;
    const existing = claimedInterceptRunsByMessage.get(message);
    if (existing?.origin.runId === origin.runId && existing.origin.cancelRevision === origin.cancelRevision && existing.origin.chatId === origin.chatId && (existing.swipeId === currentSwipeId || existing.swipeId === 0 && currentSwipeId === 1)) {
        existing.swipeId = currentSwipeId;
        return existing;
    }
    const record = getGenerationRecord(origin, true);
    const claimed = { ...record, swipeId: currentSwipeId };
    claimedInterceptRunsByMessage.set(message, claimed);
    return claimed;
}

function peekInterceptRunsForMessage(message) {
    const claimed = claimedInterceptRunsByMessage.get(message);
    const currentSwipeId = message?.swipe_id ?? 0;
    if (!claimed || (claimed.swipeId !== currentSwipeId && !(claimed.swipeId === 0 && currentSwipeId === 1))) return [];
    claimed.swipeId = currentSwipeId;
    return Array.isArray(claimed.runs) ? [...claimed.runs] : [];
}

function clearInterceptRunsForMessage(message) {
    const claimed = claimedInterceptRunsByMessage.get(message);
    if (!claimed) return;
    pendingGenerationRecords.delete(claimed.key);
    if (Array.isArray(claimed.runs)) claimed.runs.length = 0;
}

function storePreGenerationInterceptHistory(message, runs) {
    if (!message || !Array.isArray(runs) || runs.length === 0) {
        return false;
    }

    const storedRuns = runs
        .map(result => sanitizePreGenerationInterceptRunForStorage(result))
        .filter(result => result && typeof result === 'object' && result.status !== 'skipped-empty-prompt');

    if (storedRuns.length === 0) {
        return false;
    }

    setAgentExtraValue(message, PRE_GENERATION_INTERCEPT_HISTORY_KEY, storedRuns.slice(-MAX_TRANSFORM_HISTORY));
    return true;
}

function getConfiguredHelperPrefillText() {
    return getGlobalSettings()?.helperPrefillMessages ?? '';
}

function appendConfiguredHelperPrefillMessages(promptMessages) {
    const helperPrefillText = getConfiguredHelperPrefillText();
    const helperPrefillMessages = parseHelperPrefillMessages(helperPrefillText);
    if (helperPrefillMessages.length === 0) {
        return {
            promptMessages,
            allowAssistantPrefillTail: false,
        };
    }

    return {
        promptMessages: appendHelperPrefillMessages(promptMessages, helperPrefillText),
        allowAssistantPrefillTail: helperPrefillMessages.at(-1)?.role === 'assistant',
    };
}

function getUserFinalPromptTransformMessages(promptMessages, options = {}) {
    const messages = (Array.isArray(promptMessages) ? promptMessages : [])
        .filter(message => message && typeof message === 'object')
        .map(message => ({
            ...message,
            role: String(message.role ?? 'user').trim().toLowerCase() || 'user',
        }));

    if (messages.length === 0) {
        return [{ role: 'user', content: 'Return only the requested transformed text.' }];
    }

    const hasToolCallContext = messages.some(message => message.role === 'tool' || Array.isArray(message.tool_calls));
    const lastMessage = messages[messages.length - 1];
    if (lastMessage.role === 'user' || hasToolCallContext) {
        return messages;
    }

    if (options.allowAssistantPrefillTail && lastMessage.role === 'assistant') {
        return messages;
    }

    // Prompt-transform helper prompts are synthetic requests, not real chat/tool-call tails.
    // Keep providers that reject assistant-prefill tails happy by appending a tiny user turn
    // instead of role-flipping any existing assistant content.
    return [
        ...messages,
        { role: 'user', content: 'Return only the requested transformed text.' },
    ];
}

async function requestMainModelPromptTransform(context, promptMessages, maxTokens, options = {}, signal = null) {
    const generate = context?.generateRawData ?? context?.generateRaw;
    if (typeof generate !== 'function') {
        throw new Error(uiText('The main connection does not support isolated agent requests. Choose a saved connection profile.'));
    }
    const response = await generate({
        prompt: structuredClone(getUserFinalPromptTransformMessages(promptMessages, options)),
        api: context.mainApi,
        instructOverride: context.mainApi === 'openai',
        responseLength: maxTokens,
        trimNames: false,
        signal,
        cacheScope: 'auxiliary',
        literalPrompt: options.literalPrompt === true,
        ...(options.validateStoryRoute && { validateStoryRoute: options.validateStoryRoute }),
    });

    return {
        output: extractProfileResponseText(response, { preserveWhitespace: options.preserveWhitespace === true }),
        runner: 'main',
        profileId: '',
        lengthLimited: isGenerationLengthFinish(response),
        assistantPrefillSkipped: assistantPrefillWasSkipped(response),
    };
}

const PERMANENT_REQUEST_STATUSES = new Set([400, 401, 402, 403, 404, 413, 422, 429]);

/**
 * Reads the HTTP status carried by a request failure, looking through wrapped causes.
 * @param {unknown} error
 * @returns {number|null}
 */
function getRequestErrorStatus(error) {
    let current = error;
    for (let depth = 0; current && depth < 5; depth++) {
        if (Number.isInteger(current.status)) {
            return current.status;
        }
        current = current.cause;
    }
    return null;
}

/**
 * Reports whether a model request failed in a way that leaves its result unknown: a lost
 * connection, a timeout or a server error other than a busy refusal (503/529).
 * @param {unknown} error
 * @returns {boolean}
 */
function isUnknownProviderOutcome(error) {
    if (error?.name === 'AbortError') return false;
    const status = getRequestErrorStatus(error);
    if (status === null) return error?.providerRequest === true;
    return status === 408 || (status >= 500 && status !== 503 && status !== 529);
}

/**
 * Builds a human-readable error message that keeps the useful wrapped cause.
 * @param {unknown} error
 * @returns {string}
 */
function describeAgentError(error) {
    if (!(error instanceof Error)) {
        return String(error);
    }
    const parts = [error.message];
    let cause = error.cause;
    for (let depth = 0; cause && depth < 5; depth++) {
        const text = cause instanceof Error ? cause.message : String(cause);
        if (text && !parts.includes(text)) {
            parts.push(text);
        }
        cause = cause?.cause;
    }
    return parts.filter(Boolean).join(': ');
}

async function requestProfilePromptTransform(isRuntimeAllowed, CMRS, profileId, promptMessages, maxTokens, modelOverride = '', signal = null, preserveWhitespace = false) {
    const requestOptions = {
        extractData: true,
        includePreset: true,
        includeInstruct: true,
        stream: false,
        signal,
    };

    if (modelOverride && modelOverride.trim()) {
        requestOptions.modelOverride = modelOverride.trim();
    }

    let primaryResponse;
    try {
        primaryResponse = await CMRS.sendRequest(profileId, promptMessages, maxTokens, requestOptions);
        const primaryOutput = extractProfileResponseText(primaryResponse, { preserveWhitespace });
        if (primaryOutput.trim() || primaryResponse?.lengthLimited) {
            return {
                output: primaryOutput,
                runner: 'profile',
                profileId,
                lengthLimited: primaryResponse?.lengthLimited === true,
                assistantPrefillSkipped: assistantPrefillWasSkipped(primaryResponse),
            };
        }
    } catch (error) {
        if (error?.code === 'GENERATION_BLOCKED' || isAbortSignalTriggered(error, signal)) {
            throw error;
        }

        if (PERMANENT_REQUEST_STATUSES.has(getRequestErrorStatus(error))) {
            // Authentication, quota and validation failures repeat identically; do not resend.
            throw error;
        }

        // A lost connection or server error may already have produced a paid reply, so the
        // request is never re-sent with fallback formatting.
        if (error && typeof error === 'object') error.providerRequest = true;
        throw error;
    }

    let fallbackPrompt = '';
    if (typeof CMRS.constructPrompt === 'function') {
        try {
            fallbackPrompt = CMRS.constructPrompt(promptMessages, profileId) ?? '';
        } catch (error) {
            console.warn(`[InChatAgents] Failed to construct fallback prompt for ${describePromptTransformTarget(profileId, 'profile')}.`, error);
        }
    }

    if (Array.isArray(fallbackPrompt)) {
        // Chat-completion profiles return the same message array, so a retry would be identical.
        return {
            output: extractProfileResponseText(primaryResponse, { preserveWhitespace }),
            runner: 'profile',
            profileId,
            lengthLimited: primaryResponse?.lengthLimited === true,
        };
    }

    const fallbackRequestPrompt = Array.isArray(fallbackPrompt)
        ? fallbackPrompt
        : (normalizeContentText(fallbackPrompt).trim() ? normalizeContentText(fallbackPrompt) : buildFallbackPromptText(promptMessages));

    const fallbackOptions = {
        extractData: true,
        includePreset: true,
        includeInstruct: false,
        stream: false,
        signal,
    };

    if (modelOverride && modelOverride.trim()) {
        fallbackOptions.modelOverride = modelOverride.trim();
    }

    if (!isRuntimeAllowed()) {
        throw new DOMException('', 'AbortError');
    }
    const fallbackResponse = await CMRS.sendRequest(profileId, fallbackRequestPrompt, maxTokens, fallbackOptions);

    return {
        output: extractProfileResponseText(fallbackResponse, { preserveWhitespace }),
        runner: 'profile',
        profileId,
        lengthLimited: fallbackResponse?.lengthLimited === true,
    };
}

export async function runAsInternalPromptTransform(requestFn, signal = null, { companion = false } = {}) {
    signal?.throwIfAborted();
    internalPromptTransformDepth++;
    if (companion) companionPromptTransformDepth++;
    notifyAgentGenerationStateChanged();
    let active = true;
    const finish = () => {
        if (!active) return;
        active = false;
        internalPromptTransformDepth = Math.max(0, internalPromptTransformDepth - 1);
        if (companion) companionPromptTransformDepth = Math.max(0, companionPromptTransformDepth - 1);
        notifyPromptTransformIdle();
        notifyAgentGenerationStateChanged();
    };
    signal?.addEventListener('abort', finish, { once: true });
    try {
        return await requestFn();
    } finally {
        signal?.removeEventListener('abort', finish);
        finish();
    }
}

// Settings and saved profiles are live objects. Keep only the routing values from this attempt.
function agentRequestRoute(agent, profileId, modelOverride) {
    try {
        const context = getContext();
        const model = getPromptTransformRequestModel(profileId, modelOverride);
        if (!model) return null;
        const primary = resolveAgentConnectionProfile(agent);
        if (profileId) {
            const profile = context.ConnectionManagerRequestService?.getProfile(profileId);
            if (!profile?.api) return null;
            return [primary, model, profile.api, profile['api-url'], profile.proxy, profile.preset, profile['secret-id']];
        }
        const settings = context.chatCompletionSettings;
        const source = settings?.chat_completion_source;
        if (context.mainApi !== 'openai' || !source) return null;
        const endpoint = source === 'custom' ? settings.custom_url : source === 'vertexai' ? settings.vertexai_region : settings[`${source}_endpoint`];
        return [primary, model, context.mainApi, source, endpoint, settings.reverse_proxy];
    } catch {
        // A missing profile disables the retry without interfering with the original dispatch.
        return null;
    }
}

export async function requestPromptTransform(agent, promptMessages, maxTokens, options = {}) {
    const diagnosticHandles = [];
    let diagnosticOutcome = 'done';
    try {
        if (options.diagnosticHandle == null) {
            for (const item of (options.runtimeAgents?.length ? options.runtimeAgents : [agent]).slice(0, 8)) {
                diagnosticHandles.push(globalThis.NeconyanCrashDiagnostics?.beginAgent?.({ id: item.id, sourceTemplateId: item.sourceTemplateId, phase: isCompanionAgent(item) ? 'companions' : 'post' }));
            }
        }
    } catch { /* Optional diagnostics. */ }
    try {
        // Editor helpers build their own prompt without running a saved Agent.
        // Their live editor guard owns the request instead of the chat's Agent filter.
        const hasAgentId = Boolean(agent?.id);
        const editorOwned = options.editorOwned === true && Boolean(agent) && !hasAgentId && !options.runtimeAgents?.length
            && Boolean(options.signal) && typeof options.isCurrent === 'function' && Number.isInteger(options.cancelRevision);
        const isRequestCurrent = () => !options.signal?.aborted
        && (!options.isCurrent || options.isCurrent())
        && (options.cancelRevision === undefined || options.cancelRevision === agentGenerationCancelRevision);
        const isRuntimeAllowed = () => isRequestCurrent()
        && (editorOwned || isAgentRuntimeAllowed(agent))
        && (options.runtimeAgents ?? []).every(isAgentRuntimeAllowed);
        if (!isRuntimeAllowed()) {
            throw new DOMException('', 'AbortError');
        }
        const profileId = resolveAgentConnectionProfile(agent);
        const isTrackerRepair = isTrackerRepairRunAgent(agent);
        // A saved tracker repair connection uses its own model, like a fallback does.
        const modelOverride = typeof agent.modelOverride === 'string' && !(isTrackerRepair && getTrackerRepairConnectionProfile(getGlobalSettings()))
            ? agent.modelOverride.trim()
            : '';
        const attemptTimeoutMs = isTrackerRepair ? getTrackerRepairTimeoutMs(getGlobalSettings()) : 0;
        const context = getContext();
        const CMRS = context?.ConnectionManagerRequestService;
        // Companion notes stay within the chat's reply length. Other Agents may return a whole reply or context, so they keep all the room left.
        const chatLimit = isCompanionAgent(agent) && !editorOwned && context?.mainApi === 'openai' ? context.chatCompletionSettings?.openai_max_tokens : undefined;
        const requestAbortController = new AbortController();
        const abortFromCaller = () => requestAbortController.abort();
        const runAllowedRequest = (requestFn, signal) => runAsInternalPromptTransform(() => {
            if (!isRuntimeAllowed()) throw new DOMException('', 'AbortError');
            return requestFn();
        }, signal, {
            companion: isCompanionAgent(agent) || (options.runtimeAgents ?? []).some(isCompanionAgent),
        });
        activeAgentRequestAbortControllers.add(requestAbortController);
        options.signal?.addEventListener('abort', abortFromCaller, { once: true });

        const requestConnection = async (attemptProfileId, attemptModelOverride, signal) => {
            const prefill = prepareHelperPartialPrefill(promptMessages, getGlobalSettings().kimiPartialPrefill,
                getPromptTransformRequestModel(attemptProfileId, attemptModelOverride));
            const allowAssistantPrefillTail = prefill.active || options.allowAssistantPrefillTail;
            const route = () => agentRequestRoute(agent, attemptProfileId, attemptModelOverride);
            const original = route();
            const dispatch = (limit, validateStoryRoute) => runAllowedRequest(() => {
                if (attemptProfileId) {
                    if (!CMRS || typeof CMRS.sendRequest !== 'function') {
                        throw new Error(formatLocaleSlots(uiText('profile "${0}" is set, but Connection Manager is unavailable.'), getConnectionProfileDisplayName(attemptProfileId)));
                    }
                    return requestProfilePromptTransform(isRuntimeAllowed, CMRS, attemptProfileId, prefill.messages, limit, attemptModelOverride, signal, options.preserveWhitespace === true);
                }
                return requestMainModelPromptTransform(context, prefill.messages, limit, { ...options, allowAssistantPrefillTail, validateStoryRoute }, signal);
            }, signal);

            let result;
            try {
                result = await dispatch(maxTokens);
            } catch (error) {
                if (!original || signal.aborted || isAbortSignalTriggered(error, signal) || error?.code === 'GENERATION_BLOCKED') throw error;
                const failure = attemptProfileId ? error?.cause : error;
                const status = attemptProfileId ? failure?.status : failure?.httpStatus;
                if (failure?.providerStatus !== 400 || (status !== 400 && status !== 200)) throw error;
                const smaller = outputTokenRetryLimit(failure.message, maxTokens, chatLimit);
                if (smaller === null) throw error;

                const validateRetry = () => {
                    if (signal.aborted || !isRuntimeAllowed()) throw new DOMException('', 'AbortError');
                    const current = route();
                    if (!current || !original.every((value, index) => value === current[index])) throw error;
                };
                validateRetry();
                result = await dispatch(smaller, validateRetry);
            }
            // Profiles always receive the assistant tail; the main model only when it is allowed.
            const sentMessages = attemptProfileId || allowAssistantPrefillTail ? prefill.messages : [];
            // When the server left the prefill out, the reply does not start with it and must not be joined to it.
            const prefillSkipped = result.assistantPrefillSkipped === true;
            const output = prefillSkipped ? result.output : stripPrefilledReasoning(result.output, sentMessages);
            return { ...result, output: prefillSkipped ? output : joinHelperPartialPrefill(output, prefill.reply) };
        };
        // Each attempt stops waiting as soon as it is cancelled or runs out of time, even when the
        // connection ignores the abort, so a stalled request cannot keep Agents marked as running.
        const runAttempt = async (attemptProfileId, attemptModelOverride) => {
            const attemptAbortController = new AbortController();
            const abortAttempt = () => attemptAbortController.abort();
            let timedOut = false;
            const timer = attemptTimeoutMs > 0
                ? setTimeout(() => { timedOut = true; abortAttempt(); }, attemptTimeoutMs)
                : null;
            requestAbortController.signal.addEventListener('abort', abortAttempt, { once: true });
            if (requestAbortController.signal.aborted) abortAttempt();
            try {
                return await new Promise((resolve, reject) => {
                    const rejectOnAbort = () => reject(new DOMException('', 'AbortError'));
                    if (attemptAbortController.signal.aborted) return rejectOnAbort();
                    attemptAbortController.signal.addEventListener('abort', rejectOnAbort, { once: true });
                    let pending;
                    try {
                        pending = Promise.resolve(requestConnection(attemptProfileId, attemptModelOverride, attemptAbortController.signal));
                    } catch (error) {
                        pending = Promise.reject(error);
                    }
                    pending
                        .then(resolve, reject)
                        .finally(() => attemptAbortController.signal.removeEventListener('abort', rejectOnAbort));
                });
            } catch (error) {
                if (timedOut && !requestAbortController.signal.aborted) {
                    const seconds = Math.round(attemptTimeoutMs / 1000);
                    throw new Error(attemptProfileId
                        ? formatLocaleSlots(uiText('profile "${0}" did not answer within ${1} seconds.'), getConnectionProfileDisplayName(attemptProfileId), seconds)
                        : formatLocaleSlots(uiText('the main model did not answer within ${0} seconds.'), seconds));
                }
                throw error;
            } finally {
                if (timer) clearTimeout(timer);
                requestAbortController.signal.removeEventListener('abort', abortAttempt);
            }
        };
        // Check usable output before accepting a connection, including caller-specific tracker
        // validation. Fallbacks use their own model, never the Agent's model override.
        const attempts = [
            { profileId, modelOverride },
            ...getAgentConnectionFallbacks(agent, profileId).map(fallbackId => ({ profileId: fallbackId, modelOverride: '' })),
        ];

        // A combined response can still serve its remaining allowed members. Each caller
        // checks eligibility before applying its part; ownership cancellation rejects all.
        const settle = response => {
            if (!isRequestCurrent() || requestAbortController.signal.aborted) throw new DOMException('', 'AbortError');
            return response;
        };

        const isEmptyOutput = output => !output.trim() || options.isEmptyOutput?.(output) === true;

        try {
            let rejectedResponse = null;
            let emptyResponse = null;
            let lastError = null;
            // A caller retrying one part of a combined reply starts after the connections it already used.
            const firstAttempt = Math.max(0, Number(options.firstAttempt) || 0);
            for (const [index, attempt] of attempts.entries()) {
                if (index < firstAttempt) continue;
                const target = describePromptTransformTarget(attempt.profileId, attempt.profileId ? 'profile' : 'main');
                let response;
                try {
                    response = await runAttempt(attempt.profileId, attempt.modelOverride);
                    response = {
                        ...response,
                        model: String(response?.model ?? '').trim() || getPromptTransformRequestModel(attempt.profileId, attempt.modelOverride),
                    };
                } catch (error) {
                    const refused = options.fallbackOnRefusal && error?.generationOutcome?.status === 'blocked';
                    if (error?.code === 'GENERATION_BLOCKED' && !refused || isAbortSignalTriggered(error, requestAbortController.signal) || !isRequestCurrent()) throw error;
                    lastError = error;
                    if (index < attempts.length - 1) {
                        console.warn(`[InChatAgents] ${agent?.name || 'Agent'} failed on ${target}; trying the next fallback connection.`, error);
                    }
                    continue;
                }
                if (index > 0) {
                    response = { ...response, fallbackIndex: index, fallbackFrom: profileId };
                }
                const output = String(response?.output ?? '');
                const empty = !response?.lengthLimited && isEmptyOutput(output);
                if (!empty && !response?.lengthLimited && (!options.acceptOutput || options.acceptOutput(output))) {
                    return settle({ ...response, unusedFallbacks: attempts.length - 1 - index });
                }
                // Keep the original result for existing repair/error handling if every connection fails.
                if (empty) emptyResponse ??= response;
                else rejectedResponse ??= response;
                if (index < attempts.length - 1) {
                    console.warn(`[InChatAgents] ${agent?.name || 'Agent'} returned an incomplete or unusable reply from ${target}; trying the next fallback connection.`);
                }
            }
            if (rejectedResponse) return settle(rejectedResponse);
            // A blank reply must not hide why the fallback connections failed.
            if (lastError) throw lastError;
            return settle(emptyResponse);
        } finally {
            options.signal?.removeEventListener('abort', abortFromCaller);
            activeAgentRequestAbortControllers.delete(requestAbortController);
        }
    } catch (error) { diagnosticOutcome = error?.name === 'AbortError' ? 'cancel' : 'error'; throw error; } finally { try { for (const handle of diagnosticHandles) globalThis.NeconyanCrashDiagnostics?.endAgent?.(handle, diagnosticOutcome); } catch { /* Optional diagnostics. */ } }
}

function substitutePrefillCandidate(value, message) {
    if (typeof value !== 'string' || !value) {
        return '';
    }

    try {
        return substituteParams(value, { name2Override: String(message?.name ?? '').trim() }) || '';
    } catch {
        return value;
    }
}

function getProtectedKimiPartialPrefill(message, messageIndex, messageText) {
    // Stored AI replies usually omit is_system entirely, so only an explicit true marks a system message.
    if (!message || message.is_user || message.is_system || !Number.isInteger(messageIndex)) {
        return '';
    }

    const api = String(message.extra?.api ?? '').trim().toLowerCase();
    const isKimiReply = ['custom', 'moonshot', 'nanogpt', 'openrouter'].includes(api) && isKimiK3Model(message.extra?.model);
    const context = getContext?.() ?? {};
    const kimiPartialPrefill = substitutePrefillCandidate(context.chatCompletionSettings?.kimi_partial_prefill, message);

    // Neconyan: the itemized prompt record is browser-local and keyed by message index, so it goes
    // missing after reloads, deletions or storage clears. Without a fallback the rewrite agent is
    // handed the unclosed <think> prefill and treats the whole reply as reasoning to delete.
    const candidates = [];
    if (isKimiReply) {
        candidates.push(
            itemizedPrompts.find(item => Number(item?.mesId) === messageIndex)?.promptBias,
            kimiPartialPrefill,
            substitutePrefillCandidate(context.powerUserSettings?.user_prompt_bias, message),
        );
    } else if (kimiPartialPrefill.trim()) {
        // The Kimi-only prefill is specific enough to trust even when the reply metadata is incomplete.
        candidates.push(kimiPartialPrefill);
    }

    return candidates
        .filter(candidate => typeof candidate === 'string' && candidate.trim() && messageText.startsWith(candidate))
        .reduce((longest, candidate) => candidate.length > longest.length ? candidate : longest, '');
}

function stripEchoedPartialPrefill(outputText, protectedPartialPrefill) {
    // A reply that is only a wrapper tag carries no text; accepting it would wipe the message.
    if (/^\s*<\/?assistant_response>\s*$/i.test(outputText)) {
        return '';
    }

    if (!protectedPartialPrefill) {
        return outputText;
    }

    const trimmedPrefill = protectedPartialPrefill.trim();
    if (trimmedPrefill && outputText.startsWith(trimmedPrefill)) {
        return outputText.slice(trimmedPrefill.length).replace(/^\s+/, '');
    }

    return outputText;
}

/** The one enabled Agent that may write a missing reply: an inline post pass, never for greetings or impersonation. */
function thinkingRecoveryAgentFor(agents, generationType) {
    if (isGreetingGenerationType(generationType) || isImpersonateGenerationType(generationType)) return null;
    return agents.find(agent => isThinkingRecoveryAgent(agent) && isAgentRuntimeAllowed(agent) && !isCompanionAgent(agent)
        && (agent.phase === 'post' || agent.phase === 'both') && agent.postProcess?.promptTransformEnabled) ?? null;
}

/**
 * A blank reply, or a continuation, that carries thinking may only be decided after its stream has finished writing
 * its markers. Until then the early fallback paths must leave it alone, without recording it as processed.
 */
function awaitsThinkingRecoveryCompletion(message, generationType, snapshot) {
    if (isStreamCompleted(message)) return false;
    const reasoning = message?.extra?.reasoning;
    if (typeof reasoning !== 'string' || !reasoning.trim()) return false;
    const continuation = normalizeGenerationType(generationType) === 'continue';
    if (!continuation && String(message.mes ?? '').trim()) return false;
    return Boolean(thinkingRecoveryAgentFor(getActiveAgentsForMessage(generationType, snapshot), generationType));
}

async function runThinkingRecoveryAgent(agent, message, generationType, reasoning, messageIndex, { cancelRevision, isCurrent, continuation = false, prefix = '', toolResults = '' }) {
    const profileId = resolveAgentConnectionProfile(agent);
    const base = { agentId: agent.id, agentName: agent.name, mode: 'rewrite', profileId, ...getPromptTransformRunMetadata(agent, profileId),
        timestamp: new Date().toISOString(), runner: 'none' };
    // A stale reply, a disabled Agent or a changed target is checked before any billed request, not after it.
    if (cancelRevision !== agentGenerationCancelRevision || !isAgentRuntimeAllowed(agent) || !isCurrent()) {
        return { ...base, status: 'cancelled', text: '' };
    }
    const assistantName = String(message?.name ?? '').trim();
    const expandedPrompt = withGroupTargetPrompt(message, chat, () => substituteParams(agent.prompt, {
        name2Override: assistantName,
        original: reasoning,
        dynamicMacros: buildPromptDynamicMacros(reasoning, message, agent, generationType),
    }).trim(), readGroupSceneRules(chat_metadata, chat));
    if (!expandedPrompt) return { ...base, status: 'skipped-empty-prompt', text: '' };
    const helperRequest = appendConfiguredHelperPrefillMessages(buildThinkingRecoveryMessages(expandedPrompt, {
        reasoning, assistantName, generationType, recentChat: getPromptTransformRecentChat(agent, message, messageIndex), continuation, prefix, toolResults,
    }));
    const showNotifications = shouldShowPromptTransformNotifications(agent);
    const runningToast = showNotifications ? showPromptTransformRunningToast(agent, 'rewrite', profileId) : null;
    try {
        const response = await requestPromptTransform(agent, helperRequest.promptMessages,
            normalizePromptTransformMaxTokens(agent.postProcess?.promptTransformMaxTokens),
            {
                allowAssistantPrefillTail: helperRequest.allowAssistantPrefillTail, preserveWhitespace: continuation, fallbackOnRefusal: true,
                // A refused recovery moves to the next fallback connection; the last refusal still ends as an empty recovery.
                acceptOutput: output => !cleanThinkingRecoveryOutput(output, { reasoning, continuation, refusalGuard: false })
                    || !!cleanThinkingRecoveryOutput(output, { reasoning, continuation, refusalGuard: true }),
            });
        const runBase = {
            ...base,
            profileId: response.profileId ?? profileId,
            ...getPromptTransformRunMetadata(agent, response.profileId ?? profileId, response.model),
            runner: response.runner || 'none',
        };
        if (cancelRevision !== agentGenerationCancelRevision) return { ...runBase, status: 'cancelled', text: '' };
        const status = response.lengthLimited ? 'length-limited' : 'done';
        const text = cleanThinkingRecoveryOutput(response.output, { status, reasoning, continuation, refusalGuard: true });
        const finalStatus = text ? 'done' : status === 'done' ? 'empty' : status;
        if (showNotifications) {
            if (text) {
                showPromptTransformResultToast(agent, { status: 'changed' });
            } else if (response.lengthLimited) {
                toastr.warning('Agent output hit the Max Response Tokens limit and was cut off; original message preserved. Raise Max Response Tokens in this agent\u2019s settings.', escapeToastHtml(agent.name), { timeOut: 8000 });
            } else if (String(response.output ?? '').trim()) {
                toastr.warning('Agent returned a refusal or repeated thinking instead of the requested reply; original message preserved.', escapeToastHtml(agent.name), { timeOut: 7000 });
            } else {
                showPromptTransformResultToast(agent, { ...runBase, status: 'empty-response' });
            }
        }
        return { ...runBase, status: finalStatus, text };
    } catch (error) {
        console.warn(`[InChatAgents] Thinking recovery failed in agent "${agent.name}":`, error);
        const errorMessage = describeAgentError(error);
        const failed = { ...base, status: 'error', text: '', error: errorMessage, ...(error?.code ? { code: error.code } : {}) };
        if (showNotifications && cancelRevision === agentGenerationCancelRevision) {
            showPromptTransformResultToast(agent, failed);
        }
        return failed;
    } finally {
        clearPromptTransformRunningToast(runningToast);
    }
}

/** Group replies name their speaker on progress toasts; solo replies keep the plain title. */
function startPostGenProgressToast(agents, messageIndex) {
    if (!getGlobalSettings()?.promptTransformShowNotifications) return null;
    const shown = agents.filter(agent => isAgentRuntimeAllowed(agent)
        && !isThinkingRecoveryAgent(agent)
        && shouldShowPromptTransformNotifications(agent));
    if (!shown.length) return null;
    const progress = showAgentProgressToast({
        key: `post-gen:${Number.isInteger(messageIndex) ? messageIndex : 'text'}`,
        kind: 'post-gen',
        title: POST_GEN_PROGRESS_TITLE,
        subject: groupSpeakerSubject(Number.isInteger(messageIndex) ? chat[messageIndex] : null, Boolean(getContext()?.groupId)),
        agents: shown.map(agent => ({ id: agent.id, name: agent.name || 'In-Chat Agent' })),
    });
    return progress.dismissed ? null : progress;
}

async function runPromptTransformAgent(agent, message, generationType, messageTextOverride = null, messageIndex = null, options = {}) {
    const progress = options.progressChip === false ? null : options.progressToast;
    if (!progress) return await runPromptTransformAgentRequest(agent, message, generationType, messageTextOverride, messageIndex, options);
    progress.markRunning(agent.id);
    try {
        const result = await runPromptTransformAgentRequest(agent, message, generationType, messageTextOverride, messageIndex, options);
        const { status, ...chip } = describePromptTransformProgress(result);
        progress.setStatus(agent.id, status, chip);
        return result;
    } catch (error) {
        progress.setStatus(agent.id, 'error', { detail: describeAgentError(error) });
        throw error;
    }
}

function expandPostPrompt(agent, message, generationType, text) {
    return withGroupTargetPrompt(message, chat, () => substituteParams(agent.prompt, {
        name2Override: String(message?.name ?? '').trim(),
        original: text,
        dynamicMacros: buildPromptDynamicMacros(text, message, agent, generationType),
    }).trim(), readGroupSceneRules(chat_metadata, chat));
}

async function runPromptTransformAgentRequest(agent, message, generationType, messageTextOverride = null, messageIndex = null, options = {}) {
    // The recovery Agent writes a missing reply through its own path; as a normal rewrite it would edit a reply that already exists.
    if (isThinkingRecoveryAgent(agent)) {
        return { agentId: agent.id, agentName: agent.name, changed: false, status: 'skipped-thinking-recovery', mode: getPromptTransformMode(agent),
            profileId: resolveAgentConnectionProfile(agent), runner: 'none', timestamp: new Date().toISOString(), outputText: '',
            nextMessageText: messageTextOverride ?? message?.mes ?? '', beforeText: messageTextOverride ?? message?.mes ?? '' };
    }
    let diagnosticHandle = null, diagnosticOutcome = 'done';
    try { diagnosticHandle = globalThis.NeconyanCrashDiagnostics?.beginAgent?.({ id: agent.id, sourceTemplateId: agent.sourceTemplateId, phase: 'post' }); } catch { /* Optional diagnostics. */ }
    try {
        const applyToMessage = options.applyToMessage !== false;
        const cancelRevision = Number.isInteger(options.cancelRevision) ? options.cancelRevision : agentGenerationCancelRevision;
        const targetState = captureMessageTargetState(message);
        const currentMessageText = unwrapAssistantResponseWrapper(
            messageTextOverride !== null ? messageTextOverride : message?.mes,
        );
        const protectedPartialPrefill = getProtectedKimiPartialPrefill(message, messageIndex, currentMessageText);
        const transformMessageText = currentMessageText.slice(protectedPartialPrefill.length);
        const normalizedGenerationType = normalizeGenerationType(generationType);
        const promptTransformMode = getPromptTransformMode(agent);
        const profileId = resolveAgentConnectionProfile(agent);
        const runMetadata = getPromptTransformRunMetadata(agent, profileId);
        const showNotifications = shouldShowPromptTransformNotifications(agent);

        const isRuntimeAllowed = () => isAgentRuntimeAllowed(agent) && (options.runtimeAgents ?? []).every(isAgentRuntimeAllowed);
        const runtimeAllowed = isRuntimeAllowed();
        if (cancelRevision !== agentGenerationCancelRevision || !runtimeAllowed || !transformMessageText.trim()) {
            const result = {
                agentId: agent.id,
                agentName: agent.name,
                changed: false,
                status: cancelRevision !== agentGenerationCancelRevision ? 'cancelled' : runtimeAllowed ? 'skipped-empty-message' : 'skipped-runtime-filter',
                mode: promptTransformMode,
                profileId,
                ...runMetadata,
                runner: 'none',
                timestamp: new Date().toISOString(),
                outputText: '',
                nextMessageText: currentMessageText,
                beforeText: currentMessageText,
            };

            return result;
        }

        const batch = options.batches?.get(agent);
        const prepared = options.prompts?.get(agent);
        if (prepared?.error) throw prepared.error;
        const expandedPrompt = prepared?.prompt ?? expandPostPrompt(agent, message, generationType, transformMessageText);

        if (!expandedPrompt) {
            const result = {
                agentId: agent.id,
                agentName: agent.name,
                changed: false,
                status: 'skipped-empty-prompt',
                mode: promptTransformMode,
                profileId,
                ...runMetadata,
                runner: 'none',
                timestamp: new Date().toISOString(),
                outputText: '',
                nextMessageText: currentMessageText,
                beforeText: currentMessageText,
            };

            return result;
        }

        const taskFor = item => ({
            prompt: options.prompts?.get(item)?.prompt ?? expandedPrompt,
            recentChat: getPromptTransformRecentChat(item, message, options.recentChatEndIndex ?? messageIndex),
            characterContext: getPromptTransformCharacterContext(item, message, normalizedGenerationType, getPromptTransformMode(item)),
        });
        const assistantName = String(message?.name ?? '').trim();
        const progressToast = options.progressToast ?? null;
        const runningToast = showNotifications && !progressToast
            ? showPromptTransformRunningToast(agent, promptTransformMode, profileId)
            : null;
        if (progressToast && options.progressChip !== false) {
            progressToast.setStatus(agent.id, 'running', { detail: `Model: ${describeAgentRunModel(runMetadata) || 'Current model'}` });
        }

        try {
            const limit = item => normalizePromptTransformMaxTokens(item.postProcess?.promptTransformMaxTokens);
            const cleanOutput = output => stripEchoedPartialPrefill(unwrapAssistantResponseWrapper(output).trim(),
                promptTransformMode === 'append' ? '' : protectedPartialPrefill);
            const send = async () => {
                const task = batch || options.promptMessages ? null : taskFor(agent);
                const messages = options.promptMessages ?? (batch ? batch.messages(taskFor, transformMessageText, assistantName, normalizedGenerationType)
                    : buildPromptTransformMessages(expandedPrompt, transformMessageText, assistantName, normalizedGenerationType,
                        promptTransformMode, task.recentChat, task.characterContext));
                const helperRequest = appendConfiguredHelperPrefillMessages(messages);
                const maxTokens = batch ? normalizePromptTransformMaxTokens(batch.agents.reduce((sum, item) => sum + limit(item), 0)) : limit(agent);
                return requestPromptTransform(agent, helperRequest.promptMessages, maxTokens, {
                    allowAssistantPrefillTail: helperRequest.allowAssistantPrefillTail, diagnosticHandle,
                    runtimeAgents: batch ? [...(options.runtimeAgents ?? []), ...batch.agents] : options.runtimeAgents,
                    fallbackOnRefusal: true, isEmptyOutput: output => !cleanOutput(output),
                    acceptOutput: output => batch ? batch.accepts(unwrapAssistantResponseWrapper(output), value => isGuardedRefusal(value, transformMessageText))
                        : !isGuardedRefusal(cleanOutput(output), transformMessageText) && (!options.acceptOutput || options.acceptOutput(output)),
                });
            };
            const response = batch ? await batch.run(agent, send, 'output', unwrapAssistantResponseWrapper) : await send();
            if (response.batchError) throw new Error(response.batchError);
            const promptOutputText = cleanOutput(response.output);

            if (!promptOutputText && !(batch && response.lengthLimited)) {
                console.warn(`[InChatAgents] ${describePromptTransformMode(promptTransformMode)} agent "${agent.name}" returned an empty response.`);
                const result = {
                    agentId: agent.id,
                    agentName: agent.name,
                    changed: false,
                    status: 'empty-response',
                    mode: promptTransformMode,
                    profileId: response.profileId,
                    ...getPromptTransformRunMetadata(agent, response.profileId, response.model),
                    runner: response.runner,
                    timestamp: new Date().toISOString(),
                    outputText: '',
                    nextMessageText: currentMessageText,
                    beforeText: currentMessageText,
                };

                if (showNotifications) {
                    showPromptTransformResultToast(agent, result);
                }

                return result;
            }

            const transformedMessageText = promptTransformMode === 'append'
                ? appendPromptTransformOutput(transformMessageText, promptOutputText)
                : promptOutputText;
            const nextMessageText = protectedPartialPrefill + transformedMessageText;
            const staleTarget = !isMessageTargetCurrent(message, targetState, messageIndex);
            // A rewrite the provider cut short at its output limit must not replace the complete original.
            const truncatedRewrite = response.lengthLimited === true;
            const refusedRewrite = !truncatedRewrite && isGuardedRefusal(promptOutputText, transformMessageText);
            if (staleTarget || truncatedRewrite || refusedRewrite || agentGenerationCancelRevision !== cancelRevision || !isRuntimeAllowed()) {
                if (staleTarget) {
                    console.info(`[InChatAgents] ${describePromptTransformMode(promptTransformMode)} agent "${agent.name}" finished after the message changed; result discarded.`);
                } else if (truncatedRewrite) {
                    console.warn(`[InChatAgents] ${describePromptTransformMode(promptTransformMode)} agent "${agent.name}" hit its output limit; the original text was kept.`);
                    if (showNotifications) {
                        toastr.warning(`${escapeToastHtml(agent.name)} ran out of room for its answer, so the original text was kept. Raise its reply length limit in the agent settings and try again.`);
                    }
                } else if (refusedRewrite) {
                    console.warn(`[InChatAgents] ${describePromptTransformMode(promptTransformMode)} agent "${agent.name}" refused; the original text was kept.`);
                    if (showNotifications) {
                        toastr.warning(t`${escapeToastHtml(agent.name)} refused, so the original text was kept.`);
                    }
                }
                return {
                    agentId: agent.id,
                    agentName: agent.name,
                    changed: false,
                    status: staleTarget ? 'stale-target' : truncatedRewrite ? 'truncated' : refusedRewrite ? 'refused' : agentGenerationCancelRevision !== cancelRevision ? 'cancelled' : 'skipped-runtime-filter',
                    mode: promptTransformMode,
                    profileId: response.profileId,
                    ...getPromptTransformRunMetadata(agent, response.profileId, response.model),
                    runner: response.runner,
                    timestamp: new Date().toISOString(),
                    outputText: '',
                    nextMessageText: currentMessageText,
                    beforeText: currentMessageText,
                };
            }

            const changed = nextMessageText !== currentMessageText;
            if (changed && applyToMessage) {
                setPostProcessingText(message, nextMessageText, options.postProcessingTarget);
                await syncPromptTransformMessageStateAsync(message, messageIndex);
            }

            console.info(`[InChatAgents] ${describePromptTransformMode(promptTransformMode)} agent "${agent.name}" ran via ${describePromptTransformTarget(response.profileId, response.runner)}${changed ? ' and changed the message.' : ' with no text change.'}`);

            const result = {
                agentId: agent.id,
                agentName: agent.name,
                changed,
                status: changed ? 'changed' : 'unchanged',
                mode: promptTransformMode,
                profileId: response.profileId,
                ...getPromptTransformRunMetadata(agent, response.profileId, response.model),
                runner: response.runner,
                timestamp: new Date().toISOString(),
                outputText: promptOutputText,
                nextMessageText,
                beforeText: currentMessageText,
            };

            if (showNotifications && !progressToast) {
                showPromptTransformResultToast(agent, result);
            }

            return result;
        } catch (error) {
            if (agentGenerationCancelRevision !== cancelRevision || generationStopRequested || isAbortSignalTriggered(error)) {
                return {
                    agentId: agent.id,
                    agentName: agent.name,
                    changed: false,
                    status: 'cancelled',
                    mode: promptTransformMode,
                    profileId,
                    ...runMetadata,
                    runner: 'cancelled',
                    timestamp: new Date().toISOString(),
                    outputText: '',
                    nextMessageText: currentMessageText,
                    beforeText: currentMessageText,
                };
            }

            console.warn(`[InChatAgents] ${describePromptTransformMode(promptTransformMode)} failed in agent "${agent.name}":`, error);
            const result = {
                agentId: agent.id,
                agentName: agent.name,
                changed: false,
                status: 'error',
                mode: promptTransformMode,
                error: describeAgentError(error),
                ...(error?.code === 'GENERATION_BLOCKED' ? { code: error.code, generationOutcome: error.generationOutcome } : {}),
                profileId,
                ...runMetadata,
                runner: 'error',
                timestamp: new Date().toISOString(),
                outputText: '',
                nextMessageText: currentMessageText,
                beforeText: currentMessageText,
            };

            if (showNotifications && !(options.stopOnBlocked && result.code === 'GENERATION_BLOCKED')) {
                if (options.failureNotices) options.failureNotices.add(agent, result);
                else showPromptTransformResultToast(agent, result);
            }

            return result;
        } finally {
            clearPromptTransformRunningToast(runningToast);
        }
    } catch (error) { diagnosticOutcome = error?.name === 'AbortError' ? 'cancel' : 'error'; throw error; } finally { try { globalThis.NeconyanCrashDiagnostics?.endAgent?.(diagnosticHandle, diagnosticOutcome); } catch { /* Optional diagnostics. */ } }
}

async function runPromptTransformAppendBatch(agents, message, generationType, messageTextOverride = null, messageIndex = null, { cancelRevision = null, runtimeAgents = [], stopOnBlocked = false, recentChatEndIndex = null, executionMode = getGlobalSettings().appendAgentsExecutionMode, failureNotices = null, progressToast = null, batches, prompts } = {}) {
    const targetState = captureMessageTargetState(message);
    const currentMessageText = unwrapAssistantResponseWrapper(
        messageTextOverride !== null ? messageTextOverride : message?.mes,
    );
    const isCancelled = () => (cancelRevision !== null && agentGenerationCancelRevision !== cancelRevision) || !runtimeAgents.every(isAgentRuntimeAllowed);

    let results = [];

    if (isCancelled()) {
        return { results, outputs: [], cancelled: true };
    }

    if (executionMode === 'sequential') {
        for (const agent of agents) {
            if (isCancelled()) {
                break;
            }

            try {
                const result = await runPromptTransformAgent(agent, message, generationType, currentMessageText, messageIndex, {
                    applyToMessage: false,
                    stopOnBlocked,
                    runtimeAgents,
                    cancelRevision,
                    recentChatEndIndex,
                    failureNotices,
                    progressToast,
                });
                results.push(result);
                if (isCancelled() || result.status === 'cancelled' || (stopOnBlocked && result.code === 'GENERATION_BLOCKED')) {
                    break;
                }
            } catch (error) {
                results.push({
                    agentId: agent.id,
                    agentName: agent.name,
                    changed: false,
                    status: 'error',
                    mode: getPromptTransformMode(agent),
                    error: describeAgentError(error),
                    ...(error?.code === 'GENERATION_BLOCKED' ? { code: error.code, generationOutcome: error.generationOutcome } : {}),
                    runner: 'error',
                    timestamp: new Date().toISOString(),
                    outputText: '',
                    nextMessageText: currentMessageText,
                    beforeText: currentMessageText,
                });
                if (stopOnBlocked && error?.code === 'GENERATION_BLOCKED') break;
            }
        }
    } else {
        const run = async agent => {
            try {
                return await runPromptTransformAgent(agent, message, generationType, currentMessageText, messageIndex, {
                    batches, prompts,
                    applyToMessage: false,
                    stopOnBlocked,
                    runtimeAgents,
                    cancelRevision,
                    recentChatEndIndex,
                    failureNotices,
                    progressToast,
                });
            } catch (error) {
                return {
                    agentId: agent.id,
                    agentName: agent.name,
                    changed: false,
                    status: 'error',
                    mode: getPromptTransformMode(agent),
                    error: describeAgentError(error),
                    ...(error?.code === 'GENERATION_BLOCKED' ? { code: error.code, generationOutcome: error.generationOutcome } : {}),
                    runner: 'error',
                    timestamp: new Date().toISOString(),
                    outputText: '',
                    nextMessageText: currentMessageText,
                    beforeText: currentMessageText,
                };
            }
        };
        if (batches?.size) {
            // Limit requests, not the number of progress entries for a shared request.
            const groups = groupByRequest(agents, agent => batches.get(agent) ?? agent);
            const completed = new Map();
            await mapWithConcurrency(groups, PARALLEL_AGENT_REQUEST_LIMIT, group => Promise.all(group.map(async agent => {
                completed.set(agent, await run(agent));
            })));
            results = agents.map(agent => completed.get(agent));
        } else {
            results = await mapWithConcurrency(agents, PARALLEL_AGENT_REQUEST_LIMIT, run);
        }
    }

    if (isCancelled() || results.some(result => result?.status === 'cancelled')) {
        return { results, outputs: [], cancelled: true };
    }

    if (!isMessageTargetCurrent(message, targetState, messageIndex) || results.some(result => result?.status === 'stale-target')) {
        return { results, outputs: [], staleTarget: true };
    }

    const agentMap = new Map(agents.map(agent => [agent.id, agent]));
    const outputs = results
        .map(result => ({ agent: agentMap.get(result?.agentId), text: unwrapAssistantResponseWrapper(result?.outputText).trim() }))
        .filter(output => output.text && isAgentRuntimeAllowed(output.agent));
    return { results, outputs };
}

function isRefusedPromptTransformRun(run) {
    return run?.status === 'refused' || run?.code === 'GENERATION_BLOCKED' && run.generationOutcome?.status === 'blocked';
}

/**
 * Runs post-generation prompt transforms over one reply. Rewrite agents edit the
 * reply in Order in sequential mode; parallel rewrites share the original and
 * are synthesised afterwards. Append agents share the reply body, and their add-on blocks are
 * cleaned of echoed text and duplicates, then joined around the finished body.
 * With Run together every agent request starts together.
 */
async function runPromptTransformPasses(agents, message, generationType, text, messageIndex = null, { cancelRevision = null, runtimeAgents = [], stopOnFailure = false, stopOnBlocked = false, stopOnFailureStatuses = null, isCurrent = () => true, recentChatEndIndex = null, executionMode = getGlobalSettings().appendAgentsExecutionMode, failureToastsShown = null, progressToast: showProgress = false } = {}) {
    const promptRuns = [];
    const progress = showProgress ? startPostGenProgressToast(agents, messageIndex) : null;
    const failureNotices = createAgentFailureNotices({ deferred: executionMode !== 'sequential', shown: failureToastsShown });
    const outcome = { cancelled: false, staleTarget: false, failed: false };
    const initialText = unwrapAssistantResponseWrapper(text);
    const isCancelled = () => (cancelRevision !== null && agentGenerationCancelRevision !== cancelRevision) || !runtimeAgents.every(isAgentRuntimeAllowed);
    const skippedRefusal = run => executionMode !== 'sequential' && isRefusedPromptTransformRun(run);
    const isFailure = run => !skippedRefusal(run) && (run?.status === 'error' || Boolean(stopOnFailureStatuses?.has?.(run?.status)));
    const rethrowBlockedResult = result => {
        if (stopOnBlocked && result?.code === 'GENERATION_BLOCKED') throw Object.assign(new Error(result.error), {
            code: result.code, generationOutcome: result.generationOutcome,
        });
    };
    const errorRun = (agent, error) => ({
        agentId: agent.id,
        agentName: agent.name,
        changed: false,
        status: 'error',
        mode: getPromptTransformMode(agent),
        error: describeAgentError(error),
        ...(error?.code === 'GENERATION_BLOCKED' ? { code: error.code, generationOutcome: error.generationOutcome } : {}),
        runner: 'error',
        timestamp: new Date().toISOString(),
    });

    const prompts = new Map();
    let batches;
    if (executionMode === 'single' && agents.length > 1 && !isCancelled()) {
        const body = initialText.slice(getProtectedKimiPartialPrefill(message, messageIndex, initialText).length);
        const eligible = agents.filter(agent => isAgentRuntimeAllowed(agent) && !isThinkingRecoveryAgent(agent) && !isTranslatorAgent(agent) && !isTrackerRepairRunAgent(agent));
        // Expand each macro once. A broken task must settle its own progress entry without blocking its peers.
        for (const agent of eligible) {
            try {
                prompts.set(agent, { prompt: expandPostPrompt(agent, message, generationType, body) });
            } catch (error) {
                prompts.set(agent, { error });
            }
        }
        batches = postPromptBatches(eligible.filter(agent => prompts.get(agent).prompt), agent => {
            const profile = resolveAgentConnectionProfile(agent);
            return JSON.stringify([profile, profile && agent.modelOverride?.trim() || '', getAgentConnectionFallbacks(agent, profile)]);
        }, agent => getPromptTransformMode(agent) === 'append');
    }
    let threw = false;
    const { draft } = await runPromptTransformStages({
        agents,
        text: initialText,
        parallel: executionMode !== 'sequential',
        isAppend: agent => getPromptTransformMode(agent) === 'append',
        isFinalPass: isTranslatorAgent,
        isPrepend: shouldPrependPromptTransformOutput,
        isAgentAllowed: isAgentRuntimeAllowed,
        shouldStop: () => {
            outcome.cancelled = outcome.cancelled || isCancelled();
            return outcome.cancelled || !isCurrent();
        },
        runRewrite: async (agent, body) => {
            let result;
            try {
                result = await runPromptTransformAgent(agent, message, generationType, body, messageIndex, {
                    batches, prompts,
                    applyToMessage: false,
                    stopOnBlocked,
                    runtimeAgents,
                    recentChatEndIndex,
                    failureNotices,
                    progressToast: progress,
                    ...(cancelRevision !== null ? { cancelRevision } : {}),
                });
            } catch (error) {
                const run = errorRun(agent, error);
                promptRuns.push(run);
                if (skippedRefusal(run)) return {};
                rethrowBlockedResult(run);
                outcome.cancelled = isCancelled();
                outcome.failed = !outcome.cancelled;
                return { stop: outcome.cancelled || stopOnFailure };
            }
            promptRuns.push(result);
            if (!skippedRefusal(result)) rethrowBlockedResult(result);
            if (result.status === 'stale-target') {
                outcome.staleTarget = true;
                return { stop: true };
            }
            if (isCancelled() || result.status === 'cancelled') {
                outcome.cancelled = true;
                return { stop: true };
            }
            if (isFailure(result)) {
                outcome.failed = true;
                if (stopOnFailure) return { stop: true };
            }
            return { text: result.nextMessageText };
        },
        runAppend: async (batchAgents, body) => {
            const batch = await runPromptTransformAppendBatch(batchAgents, message, generationType, body, messageIndex, { cancelRevision, runtimeAgents, stopOnBlocked, recentChatEndIndex, executionMode, failureNotices, progressToast: progress, batches, prompts });
            promptRuns.push(...batch.results);
            if (batch.cancelled || isCancelled()) {
                outcome.cancelled = true;
                return { stop: true };
            }
            if (batch.staleTarget) {
                outcome.staleTarget = true;
                return { stop: true };
            }
            if (batch.results.some(isFailure)) {
                batch.results.filter(isFailure).forEach(rethrowBlockedResult);
                outcome.failed = true;
                if (stopOnFailure) return { stop: true };
            }
            return { outputs: batch.outputs };
        },
        runSynthesis: async (original, rewrites, draft) => {
            const agent = rewrites.at(-1).agent;
            const synthesisAgent = { ...agent, name: 'Combined reply', postProcess: { ...agent.postProcess,
                promptTransformMaxTokens: Math.max(...rewrites.map(item => normalizePromptTransformMaxTokens(item.agent.postProcess?.promptTransformMaxTokens))) } };
            progress?.setCombining(true);
            const result = await runPromptTransformAgent(synthesisAgent, message, generationType, original, messageIndex, {
                applyToMessage: false, stopOnBlocked, runtimeAgents: [...runtimeAgents, ...agents.filter(isAgentRuntimeAllowed)], recentChatEndIndex, failureNotices,
                progressToast: progress, progressChip: false,
                ...(cancelRevision !== null ? { cancelRevision } : {}),
                promptMessages: buildPromptTransformSynthesisMessages(original, rewrites, draft),
            }).finally(() => progress?.setCombining(false));
            promptRuns.push({ ...result, mode: 'synthesis' });
            rethrowBlockedResult(result);
            if (result.status === 'stale-target') outcome.staleTarget = true;
            if (isCancelled() || ['cancelled', 'skipped-runtime-filter'].includes(result.status)) outcome.cancelled = true;
            if (outcome.staleTarget || outcome.cancelled || !isCurrent()) return { stop: true };
            if (!['changed', 'unchanged'].includes(result.status)) throw new Error('The combined Agent reply was empty or cut short. The original reply was kept.');
            return { text: result.nextMessageText };
        },
    }).catch((error) => {
        threw = true;
        throw error;
    }).finally(() => {
        failureNotices.flush();
        if (!progress) return;
        if (outcome.staleTarget || !isCurrent()) return progress.dismiss();
        // A failed Agent beside kept edits still ends as Done; its own chip shows the failure.
        const keptEdits = !stopOnFailure && promptRuns.some(run => run?.status === 'changed');
        progress.finish({ failed: threw || (outcome.failed && !keptEdits), cancelled: outcome.cancelled || isCancelled() });
    });

    // Runs finish in any order when agents run together; list them in agent Order.
    const agentOrder = new Map(agents.map((agent, index) => [agent.id, index]));
    promptRuns.sort((left, right) => (agentOrder.get(left.agentId) ?? 0) - (agentOrder.get(right.agentId) ?? 0));
    const finalText = composePromptTransformDraft(draft, joinPromptTransformText);
    if (stopOnFailure && promptRuns.some(skippedRefusal) && !promptRuns.some(run => ['changed', 'unchanged'].includes(run.status))) {
        outcome.failed = true;
    }
    if (stopOnBlocked && !outcome.cancelled && !outcome.staleTarget && isCurrent()
        && promptRuns.some(run => skippedRefusal(run) && run.code === 'GENERATION_BLOCKED')) {
        toastr.warning(t`The provider blocked an Agent request. Any successful parallel Agent edits were kept.`, 'In-Chat Agents');
    }
    return { promptRuns, text: finalText, changed: finalText !== initialText, ...outcome };
}

async function refreshMessageAfterMutation(messageIndex, message, { deferBackup = false, skipReloadFallback = false } = {}) {
    const target = captureMessageTargetState(message);
    if (!isMessageTargetCurrent(message, target, messageIndex)) return;
    const context = getContext();
    const messageElement = document.querySelector(`.mes[mesid="${messageIndex}"]`);

    if (messageElement && typeof context?.updateMessageBlock === 'function') {
        // Await the repaint so MESSAGE_UPDATED fires only after the DOM is actually
        // re-rendered. On the deferred mobile path updateMessageBlock resolves after the
        // rAF flush; otherwise it resolves synchronously. This lets DOM-mutating
        // listeners (e.g. Dialogue Colors) re-decorate against the final DOM instead of
        // racing the deferred render.
        await context.updateMessageBlock(messageIndex, message);
        if (!isMessageTargetCurrent(message, target, messageIndex)) return;

        if (typeof eventSource?.emit === 'function' && event_types?.MESSAGE_UPDATED) {
            await eventSource.emit(event_types.MESSAGE_UPDATED, messageIndex);
        }

        return;
    }

    // Off-screen messages read their current data when rendered. A whole-chat reload
    // can discard edits made during saving, so notify readers without reloading.
    if (skipReloadFallback) {
        return;
    }

    const saved = await saveChatForAgent(context, { deferBackup });
    if (!saved) console.warn('[In-Chat Agents] The message change has not been saved.');
    if (!isMessageTargetCurrent(message, target, messageIndex)) return;

    if (typeof eventSource?.emit === 'function' && event_types?.MESSAGE_UPDATED) {
        await eventSource.emit(event_types.MESSAGE_UPDATED, messageIndex);
    }
}

function scheduleMessageRefresh(messageIndex, expectedMessage, { deferBackup = false, skipReloadFallback = false } = {}) {
    const target = captureMessageTargetState(expectedMessage);
    const existingRefresh = pendingRefreshTimeouts.get(messageIndex);
    if (existingRefresh) {
        clearTimeout(existingRefresh.timeoutId);
    }

    // When a pending refresh for the same message is replaced, a full-fallback request must never be
    // downgraded to a bookkeeping-only one, or a genuine text mutation could miss its refresh.
    const mergedSkipReloadFallback = existingRefresh
        ? (existingRefresh.skipReloadFallback && skipReloadFallback)
        : skipReloadFallback;

    const timeoutId = setTimeout(async () => {
        pendingRefreshTimeouts.delete(messageIndex);

        const liveMessage = chat[messageIndex];
        if (!isMessageTargetCurrent(liveMessage, target, messageIndex, { text: false, revision: false }) || liveMessage !== expectedMessage) {
            return;
        }

        await refreshMessageAfterMutation(messageIndex, liveMessage, { deferBackup, skipReloadFallback: mergedSkipReloadFallback });
    }, 0);

    pendingRefreshTimeouts.set(messageIndex, { timeoutId, skipReloadFallback: mergedSkipReloadFallback });
}

function clearInChatAgentExtensionPrompts() {
    for (const key of Object.keys(extension_prompts)) {
        if (key.startsWith(PROMPT_KEY_PREFIX)) {
            delete extension_prompts[key];
        }
    }
    clearPathfinderExtensionPrompts();
}

function clearPathfinderExtensionPrompts() {
    for (const key of Object.keys(extension_prompts)) {
        if (PATHFINDER_RETRIEVAL_PROMPT_KEYS.includes(key) || key === PATHFINDER_AUTO_SUMMARY_PROMPT_KEY) {
            delete extension_prompts[key];
        }
    }
}

export function deactivatePathfinderRuntime() {
    invalidateToolApprovals();
    clearPathfinderRetrievalToast();
    abortActivePathfinderRetrieval('Pawthfinder disabled.');
    pathfinderSwipeRetrievalMemory.clear();
    clearPathfinderExtensionPrompts();
    toolRecursionDepth = 0;
    pendingToolSync = true;
    releaseToolAgentRegistrations();
    notifyAgentGenerationStateChanged();
}

function injectPreGenerationAgentPrompts(activeAgents, generationType) {
    const promptAgents = activeAgents.filter(agent =>
        isAgentRuntimeAllowed(agent) &&
        !isCompanionAgent(agent) &&
        (agent.phase === 'pre' || agent.phase === 'both') &&
        agent.preProcess?.mode !== 'intercept',
    );

    for (const agent of promptAgents) {
        if (isToolAgent(agent)) {
            continue;
        }

        const expandedPrompt = substituteParams(agent.prompt, {
            dynamicMacros: buildPromptDynamicMacros('', null, agent, generationType),
        });
        if (!expandedPrompt.trim()) {
            continue;
        }

        const key = PROMPT_KEY_PREFIX + agent.id;
        setExtensionPrompt(
            key,
            expandedPrompt,
            agent.injection.position,
            agent.injection.depth,
            agent.injection.scan,
            agent.injection.role,
            null,
            agent.name,
        );
    }
}

/**
 * Cleans up all in-chat agent extension prompts before a new generation.
 */
function onGenerationStarted(generationType, options, dryRun) {
    swipeNavigationPending = false;

    if (dryRun || options?.isAuxiliaryGeneration || normalizeGenerationType(generationType) === 'quiet') {
        return;
    }

    // Generate dispatches a group wrapper before any member has started.
    if (getContext()?.groupId && !is_group_generating) return;

    abortActivePathfinderRetrieval();
    releaseToolAgentRegistrations();

    currentMainGenerationType = normalizeGenerationType(generationType);
    currentMainGenerationRequestType = String(generationType ?? '').trim().toLowerCase() || 'normal';
    isNativeRoleplayGeneration = Boolean(options?.nativeRoleplay);
    resetChatBackupSequence();
    isGenerationInProgress = true;
    generationStartChatId = getCurrentSnapshotChatId();
    setPreparedActiveLore(null);
    setPreparedPresetPrompts(null);
    postProcessingInvalidatedByChatChange = false;
    toolSyncDuringGeneration = true;
    generationStopRequested = false;
    generationStartedAt = Date.now();
    lastMainGenerationEndedAt = 0;
    postProcessingGenerationRunId++;
    invalidateToolApprovals();
    stoppedGenerationRunId = -1;
    stoppedStreamingMessageIndexes.clear();
    clearLatestAssistantPostProcessingFallback();
    clearPostGenerationRecoveryCheck();
    clearMissedGenerationEndRecoveryCheck();
    clearAllPromptTransformRunningToasts();
    clearInitialGenerationToast();
    getGenerationRecord(getAgentGenerationContext(), true);
    pendingGenerationSnapshot = null;
    generationStartChatLength = chat.length;
    const latestAssistantMessageIndex = getLatestAssistantMessageIndex();
    generationStartLastAssistantIndex = latestAssistantMessageIndex;
    generationStartLastAssistantMessage = latestAssistantMessageIndex >= 0 ? chat[latestAssistantMessageIndex] : null;
    generationStartLastAssistantRevision = getMessageRevisionKey(generationStartLastAssistantMessage);
    processedPostProcessingRunsByIndex.clear();

    toolRecursionDepth = Number.isInteger(options?.depth) ? Math.max(0, options.depth) : 0;

    clearInChatAgentExtensionPrompts();
}

/** Companions held back until the last member of a group turn has spoken. */
let pendingGroupTurnCompanions = null;

function groupTurnChatKey() {
    return String(getCurrentChatId() || '');
}

function isGroupTurnStillSpeaking(messageIndex, message) {
    if (isGroupTalkBurstActive() || messageIndex !== getLatestAssistantMessageIndex()) return true;
    if (!isGroupTurnOpen()) return false;
    const turn = groupTurnForMessage({ chatId: groupTurnChatKey(), messageIndex, avatar: message?.original_avatar });
    return Boolean(turn) && turn.index < turn.speakers.length - 1;
}

/**
 * Splits a reply's Companions by group cadence. 'Once per turn' Companions wait while
 * other members are still to speak, then run together on the last reply of the turn.
 * @returns {{activeAgents: object[], progressSubject?: string}}
 */
function planGroupCompanionStage(agents, messageIndex, message, generationType) {
    if (!getContext()?.groupId || isImpersonateGenerationType(generationType) || generationType === 'quiet') {
        return { activeAgents: agents };
    }
    const cadence = getGlobalSettings().companionGroupCadence;
    const onceForTurn = agent => isCompanionAgent(agent) && effectiveCompanionGroupCadence(agent, cadence) === GROUP_CADENCE_TURN;
    const everyReply = agents.filter(agent => !onceForTurn(agent));
    const turnAgents = agents.filter(onceForTurn);
    const chatId = groupTurnChatKey();
    if (pendingGroupTurnCompanions && pendingGroupTurnCompanions.chatId !== chatId) pendingGroupTurnCompanions = null;
    if (isGroupTurnStillSpeaking(messageIndex, message)) {
        if (turnAgents.length) {
            pendingGroupTurnCompanions ??= { chatId, ids: new Set(), generationType };
            for (const agent of turnAgents) pendingGroupTurnCompanions.ids.add(agent.id);
        }
        return { activeAgents: everyReply };
    }
    const pendingIds = pendingGroupTurnCompanions?.ids ?? new Set();
    pendingGroupTurnCompanions = null;
    const ids = new Set(turnAgents.map(agent => agent.id));
    const held = [...pendingIds].filter(id => !ids.has(id) && !everyReply.some(agent => agent.id === id))
        .map(id => getEnabledAgents().find(agent => agent.id === id))
        .filter(agent => agent && isAgentRuntimeAllowed(agent) && isCompanionAgent(agent));
    const wholeTurn = [...turnAgents, ...held];
    if (!wholeTurn.length) return { activeAgents: everyReply };
    return {
        activeAgents: [...everyReply, ...wholeTurn],
        ...(everyReply.some(isCompanionAgent) ? {} : { progressSubject: COMPANION_GROUP_TURN_SUBJECT }),
    };
}

/**
 * Runs held 'Once per turn' Companions when a group turn ends before its last reply ran
 * them, such as after Stop or when Let them talk finishes.
 */
async function runPendingGroupTurnCompanions() {
    const pending = pendingGroupTurnCompanions;
    if (!pending || isGroupTalkBurstActive()) return;
    const chatId = pending.chatId;
    const idle = await waitForAgentWorkIdle({
        isCancelled: () => pendingGroupTurnCompanions !== pending || groupTurnChatKey() !== chatId || isGroupTalkBurstActive() || isGroupTurnOpen(),
    });
    if (!idle || pendingGroupTurnCompanions !== pending) return;
    pendingGroupTurnCompanions = null;
    const messageIndex = getLatestAssistantMessageIndex();
    const message = chat[messageIndex];
    const agents = getEnabledAgents().filter(agent => pending.ids.has(agent.id) && isAgentRuntimeAllowed(agent) && isCompanionAgent(agent));
    if (!message || !agents.length || !companionRuntime?.runCompanionStage) return;
    try {
        await companionRuntime.runCompanionStage({
            messageIndex,
            message,
            generationType: pending.generationType,
            activeAgents: agents,
            progressSubject: COMPANION_GROUP_TURN_SUBJECT,
        });
    } catch (error) {
        console.warn('[InChatAgents] Group turn Companions failed:', error);
    }
}

function onGroupWrapperFinished() {
    void runPendingGroupTurnCompanions();
}

function onGroupWrapperStarted({ type, nativeRoleplay } = {}) {
    // Native group turns do not dispatch a browser generation for each member.
    if (nativeRoleplay) onGenerationStarted(type, { nativeRoleplay: true }, false);
}

function onGenerationEnded(_chatLength, generationContext) {
    if (generationContext && (generationContext.runId !== postProcessingGenerationRunId
        || generationContext.chatId !== getCurrentSnapshotChatId()
        || generationContext.cancelRevision !== agentGenerationCancelRevision)) {
        return;
    }
    clearInitialGenerationToast();
    invalidateToolApprovals(true);
    abortActivePathfinderRetrieval();
    clearPathfinderRetrievalToast();
    releaseToolAgentRegistrations();

    // A generation that began before the Agents started left no record of the reply it
    // followed, so the latest reply here may be an older one, such as the greeting.
    if (postProcessingGenerationRunId === 0) return;

    if (isNativeRoleplayGeneration || stoppedGenerationRunId === postProcessingGenerationRunId) {
        isGenerationInProgress = false;
        lastMainGenerationEndedAt = Date.now();
        if (isNativeRoleplayGeneration) pendingGenerationSnapshot = null;
        clearLatestAssistantPostProcessingFallback();
        clearPostGenerationRecoveryCheck();
        clearMissedGenerationEndRecoveryCheck();
        clearDeferredPostProcessing();
        return;
    }

    if (postProcessingInvalidatedByChatChange || isCurrentGenerationChatStale()) {
        isGenerationInProgress = false;
        generationStopRequested = false;
        clearPendingPostProcessingForChatChange();
        return;
    }

    if (automaticGenerationSuppressed(generationContext ?? getAgentGenerationContext())) {
        pendingGenerationSnapshot = null;
        isGenerationInProgress = false;
        return;
    }
    pendingGenerationSnapshot ??= buildActivationSnapshot(currentMainGenerationType);
    rememberGroupCompanionKeywordRuns(pendingGenerationSnapshot);
    isGenerationInProgress = false;
    lastMainGenerationEndedAt = Date.now();
    generationStopRequested = false;
    clearMissedGenerationEndRecoveryCheck();
    // Neconyan: generation end must not clear running agent toasts. A helper or a
    // post-processing run can still be waiting on its own request, and its own
    // finally (or an explicit Stop / next generation start) clears the toast.
    queueLatestAssistantPostProcessingFromSnapshot();
    void flushDeferredPostProcessing();
    if (deferredPostProcessingQueue.size > 0) {
        scheduleDeferredPostProcessingFlush();
    }
    schedulePostGenerationRecoveryCheck();
    latestAssistantPostProcessingFallbackDeadline = Date.now() + LATEST_ASSISTANT_POST_PROCESSING_FALLBACK_WINDOW_MS;
    scheduleLatestAssistantPostProcessingFallback();
}

function onGenerationStopped(generationContext) {
    if (generationContext && (generationContext.runId !== postProcessingGenerationRunId
        || generationContext.chatId !== getCurrentSnapshotChatId()
        || generationContext.cancelRevision !== agentGenerationCancelRevision)) {
        return;
    }

    resetChatBackupSequence();

    generationStopRequested = true;
    agentGenerationCancelRevision++;
    for (const queue of manualAgentRunQueues) {
        queue.cancelRequested = true;
        clearManualAgentRunQueue(queue);
    }
    invalidateToolApprovals();
    abortActiveAgentRequests();
    releaseToolAgentRegistrations();
    stoppedGenerationRunId = postProcessingGenerationRunId;
    const stoppedMessageIndex = Number(streamingProcessor?.messageId);
    if (Number.isInteger(stoppedMessageIndex) && stoppedMessageIndex >= 0) {
        stoppedStreamingMessageIndexes.add(stoppedMessageIndex);
    }
    isGenerationInProgress = false;
    lastMainGenerationEndedAt = Date.now();
    clearLatestAssistantPostProcessingFallback();
    clearPostGenerationRecoveryCheck();
    clearMissedGenerationEndRecoveryCheck();
    clearDeferredPostProcessing();
    clearAllPromptTransformRunningToasts();
    clearAllAgentProgressToasts({ kind: 'post-gen' });
    clearPathfinderRetrievalToast();
    clearInitialGenerationToast();
    pendingGenerationRecords.clear();
    abortActivePathfinderRetrieval('Pawthfinder retrieval cancelled because generation stopped.');
    clearPathfinderExtensionPrompts();
    notifyAgentGenerationStateChanged();
}

/**
 * Injects pre-generation agent prompts.
 * @param {string} generationType
 * @param {object} options
 * @param {boolean} dryRun
 */
async function onGenerationAfterCommands(generationType, options, dryRun) {
    // A plain send settles its Roleplay workflow decision after the user's message
    // is shown, so this event carries the final value. The group host dispatch is
    // skipped here as it is in onGenerationStarted.
    if (!dryRun && !options?.isAuxiliaryGeneration && normalizeGenerationType(generationType) !== 'quiet'
        && !(getContext()?.groupId && !is_group_generating)) {
        isNativeRoleplayGeneration = Boolean(options?.nativeRoleplay);
    }
    if (options?.nativeRoleplay || options?.isAuxiliaryGeneration || normalizeGenerationType(generationType) === 'quiet') {
        // Neconyan: these replies never run Pawthfinder retrieval, so keyword
        // suppression from a previous response must not leak into their scans.
        setPathfinderRetrievalState(null);
        return;
    }

    if (!dryRun && getContext()?.groupId && !is_group_generating) return;

    const normalizedGenerationType = normalizeGenerationType(generationType);

    if (dryRun && isGenerationInProgress) {
        return;
    }

    if (dryRun) {
        clearInChatAgentExtensionPrompts();
    }

    if (!areAgentsGloballyEnabled()) {
        return;
    }

    // Decide once, after the submitted user message exists. Every later stage
    // reuses this snapshot, including its probability decision.
    const activationSnapshot = dryRun
        ? buildActivationSnapshot(normalizedGenerationType)
        : pendingGenerationSnapshot?.generationType === normalizedGenerationType
            ? cloneActivationSnapshot(pendingGenerationSnapshot, normalizedGenerationType)
            : buildActivationSnapshot(normalizedGenerationType);

    if (!dryRun) {
        pendingGenerationSnapshot = activationSnapshot;
        getGenerationRecord(getAgentGenerationContext(), true).snapshot = activationSnapshot;
        rememberGroupCompanionKeywordRuns(activationSnapshot);
    }

    const activeAgents = getSnapshotAgents(activationSnapshot);
    const pathfinderAgent = getPathfinderRuntimeAgent(activeAgents);

    if (!dryRun && pathfinderAgent) {
        abortActivePathfinderRetrieval();
        const run = {
            controller: new AbortController(),
            ...getAgentGenerationContext(),
            cacheRevision: pathfinderRetrievalCacheRevision,
            result: null,
            nativeApplied: false,
            skipWIAN: options?.skipWIAN,
        };
        run.isCurrent = () => pathfinderRetrievalRun === run && !run.controller.signal.aborted && !options?.signal?.aborted
            && !generationStopRequested && run.cancelRevision === agentGenerationCancelRevision
            && run.runId === postProcessingGenerationRunId && run.chatId === getCurrentSnapshotChatId()
            && run.cacheRevision === pathfinderRetrievalCacheRevision && areAgentsGloballyEnabled()
            && getPathfinderRuntimeAgent(getEnabledAgents())?.id === pathfinderAgent.id
            && JSON.stringify(getPathfinderRetrievalSettingsSnapshot(getAgentById(pathfinderAgent.id))) === run.settingsSignature;
        run.writePrompt = (...args) => run.isCurrent() ? setExtensionPrompt(...args) : false;
        pathfinderRetrievalRun = run;
        syncPathfinderRuntimeSettings(pathfinderAgent);
        run.settingsSignature = JSON.stringify(getPathfinderRetrievalSettingsSnapshot(pathfinderAgent));
        const retrievalCacheTarget = getPathfinderRetrievalCacheTarget(normalizedGenerationType);
        const reuseRetrievalOnSwipe = shouldReusePathfinderRetrievalOnSwipe(pathfinderAgent);
        const swipeRetrievalSignature = reuseRetrievalOnSwipe
            ? buildPathfinderSwipeRetrievalSignature(pathfinderAgent, activationSnapshot, normalizedGenerationType, retrievalCacheTarget?.messageIndex ?? chat.length)
            : '';
        const retrievalCacheSignature = buildPathfinderRetrievalCacheSignature(pathfinderAgent, activationSnapshot, normalizedGenerationType, retrievalCacheTarget);
        const cachedRetrieval = reuseRetrievalOnSwipe ? findPathfinderRetrievalCache(retrievalCacheTarget?.message, retrievalCacheSignature) : null;
        // Neconyan: a reply keeps the lore it was generated with, so swiping or
        // regenerating it reuses that selection instead of asking the retrieval
        // model to pick the same lore again.
        const reusedRetrieval = cachedRetrieval ? null : findPathfinderSwipeRetrieval(swipeRetrievalSignature);
        const reusableRetrieval = cachedRetrieval ?? reusedRetrieval;

        if (reusableRetrieval) {
            if (!run.isCurrent()) return;
            run.result = reusableRetrieval.retrieval;
            restorePathfinderRetrievalPromptSnapshot(reusableRetrieval);
            if (!cachedRetrieval && run.isCurrent() && run.result?.success && run.result.cacheable !== false && isAgentRuntimeAllowed(pathfinderAgent)) {
                // Keep the reused lore attached to the reply too, so later swipes and
                // the runtime exclusions see the same stored selection.
                storePathfinderRetrievalCache(retrievalCacheTarget?.message, retrievalCacheSignature, run.result);
            }
        } else {
            const onAbort = () => run.controller.abort(options.signal.reason);
            options?.signal?.addEventListener('abort', onAbort, { once: true });
            if (options?.signal?.aborted) onAbort();
            activePathfinderRetrievalAbortControllers.add(run.controller);
            notifyAgentGenerationStateChanged();

            try {
                if (shouldShowPathfinderRetrievalToast(pathfinderAgent)) {
                    showPathfinderRetrievalToast();
                }
                run.result = await runSidecarRetrieval(run.writePrompt, extension_prompt_types, extension_prompt_roles, run.controller.signal, {
                    chatMessages: getPathfinderRetrievalContextSnapshot(retrievalCacheTarget?.messageIndex ?? chat.length),
                });
            } finally {
                if (pathfinderRetrievalRun === run) clearPathfinderRetrievalToast();
                activePathfinderRetrievalAbortControllers.delete(run.controller);
                options?.signal?.removeEventListener('abort', onAbort);
                notifyAgentGenerationStateChanged();
            }

            if (run.isCurrent() && run.result?.success && run.result.cacheable !== false && isAgentRuntimeAllowed(pathfinderAgent)) {
                storePathfinderRetrievalCache(retrievalCacheTarget?.message, retrievalCacheSignature, run.result);
                rememberPathfinderSwipeRetrieval(swipeRetrievalSignature, run.result);
            }
        }

        // Neconyan: remember whether this response's own retrieval succeeded so
        // the World Info keyword-activation policy can fall back to native
        // keywords whenever it did not.
        setPathfinderRetrievalState({ retrievalSucceeded: run.result?.success === true, selectedEntries: run.result?.selectedEntries });

        if (run.controller.signal.aborted || pathfinderRetrievalRun !== run || (!run.isCurrent() && isAgentRuntimeAllowed(pathfinderAgent))
            || generationStopRequested || options?.signal?.aborted || run.cancelRevision !== agentGenerationCancelRevision
            || run.runId !== postProcessingGenerationRunId || run.chatId !== getCurrentSnapshotChatId()) {
            return;
        }

        // A runtime exclusion must not suppress other agents belonging to this response.
        if (!isAgentRuntimeAllowed(pathfinderAgent)) {
            clearPathfinderExtensionPrompts();
        } else if (shouldAutoSummarize() && isPathfinderSummarizeToolEnabled(pathfinderAgent)) {
            setExtensionPrompt(
                PATHFINDER_AUTO_SUMMARY_PROMPT_KEY,
                'Pawthfinder memory summary is due. If the recent conversation contains a meaningful scene, event, state change, or resolved arc, call Pathfinder_Summarize with a concise title, useful content, significance, and arc when applicable. If nothing important happened, do not call it.',
                extension_prompt_types.IN_PROMPT,
                4,
                false,
                extension_prompt_roles.SYSTEM,
            );
            // Neconyan: do NOT reset the counter here. The counter is reset
            // only after the Pathfinder_Summarize tool actually writes a summary.
            // Resetting at injection time caused the interval to be consumed even
            // when the model skipped or failed the tool call, preventing future
            // summaries from triggering. (#530)
        }
    }

    if (!dryRun && !pathfinderAgent) {
        // Neconyan: Pawthfinder is not part of this response; drop any stale
        // keyword suppression from a previous response.
        setPathfinderRetrievalState(null);
    }

    injectPreGenerationAgentPrompts(activeAgents, generationType);
    companionRuntime?.injectCompanionFeedbackPrompts?.(activeAgents.filter(isAgentRuntimeAllowed), {
        excludeMessage: options?.companionHistoryTarget ?? null,
        excludedPromptIds: options?.excludedCompanionPromptIds,
        generationType,
    });

    if (!dryRun) {
        syncToolAgentRegistrations();
    }
}

// A completed thinking-only reply may enter recovery; other failures still stop every automatic Agent.
function messageAutomaticGenerationSuppressed(message) {
    if (!messageGenerationSuppressed(message)) return false;
    return !(thinkingRecoveryInput(message, chat[chat.indexOf(message) + 1]).eligible
        && getEnabledAgents().some(agent => isThinkingRecoveryAgent(agent) && isAgentRuntimeAllowed(agent)));
}

/**
 * Runs post-generation utilities on the received message and snapshots active regex scripts.
 * @param {number} messageIndex
 * @param {string} generationType
 * @param {{ generationType: string, activeAgentIds: string[], chatId: string } | null} activationSnapshot
 */
async function processReceivedMessage(messageIndex, generationType, activationSnapshot = null, retryAttempt = 0) {
    if (isNativeRoleplayGeneration || automaticGenerationSuppressed(getAgentGenerationContext()) || messageAutomaticGenerationSuppressed(chat[messageIndex])) return;
    const message = chat[messageIndex];
    if (!message || message.is_user || message.is_system) {
        return;
    }

    if (!isAssistantPostProcessingGenerationType(activationSnapshot?.generationType ?? generationType)) {
        return;
    }

    const swipeId = Number(message?.swipe_id);
    const inFlightKey = `${messageIndex}:${Number.isInteger(swipeId) ? swipeId : 0}`;
    if (postProcessingInFlightKeys.has(inFlightKey)) {
        return await postProcessingInFlightKeys.get(inFlightKey).promise;
    }

    // Register before starting: a run that ends without awaiting (an already processed reply)
    // clears its entry synchronously, so registering afterwards would leave it stuck.
    const inFlightRun = { promise: null };
    postProcessingInFlightKeys.set(inFlightKey, inFlightRun);
    inFlightRun.promise = runReceivedMessagePostProcessing(messageIndex, message, generationType, activationSnapshot, { retryAttempt, inFlightKey, inFlightRun });
    return await inFlightRun.promise;
}

async function runReceivedMessagePostProcessing(messageIndex, message, generationType, activationSnapshot, { retryAttempt = 0, inFlightKey, inFlightRun }) {
    const initialText = message.mes;
    const postProcessingTarget = { text: initialText, valid: true, state: captureMessageTargetState(message) };
    const operationCancelRevision = agentGenerationCancelRevision;
    const isOperationCurrent = () => !messageAutomaticGenerationSuppressed(message) && !automaticGenerationSuppressed(getAgentGenerationContext()) && agentGenerationCancelRevision === operationCancelRevision
        && postProcessingTarget.valid && isMessageTargetCurrent(message, postProcessingTarget.state, messageIndex);
    postProcessingTargets.set(message, postProcessingTarget);
    if (retryAttempt === 0 || !agentFailureToastsShown.has(message)) agentFailureToastsShown.set(message, new Set());
    let pipelineCompleted = false;
    let alreadyProcessed = false;
    let failureDetail = '';
    let failureOutcomeUnknown = false;
    let runKey = '', indexRunKey = '';
    try {
        if (awaitsThinkingRecoveryCompletion(message, generationType, cloneActivationSnapshot(activationSnapshot ?? pendingGenerationSnapshot
            ?? buildActivationSnapshot(generationType), generationType))) {
            alreadyProcessed = true;
            return;
        }
        syncAssistantMessageTextToSwipe(message);

        const resolvedActivationSnapshot = activationSnapshot
            ? cloneActivationSnapshot(activationSnapshot, generationType)
            : cloneActivationSnapshot(pendingGenerationSnapshot ?? buildActivationSnapshot(generationType), generationType);
        runKey = getPostProcessingRunKey(message, generationType, resolvedActivationSnapshot);
        indexRunKey = getPostProcessingIndexRunKey(message, messageIndex, generationType, resolvedActivationSnapshot);
        if (hasProcessedPostProcessingRun(message, runKey, messageIndex, indexRunKey)) {
            alreadyProcessed = true;
            return;
        }

        const allActiveAgents = getActiveAgentsForMessage(generationType, resolvedActivationSnapshot);
        const thinkingRecoveryAgent = thinkingRecoveryAgentFor(allActiveAgents, generationType);
        const activeAgents = allActiveAgents.filter(agent => !isThinkingRecoveryAgent(agent));
        let chatStateChanged = false;
        let messageDisplayChanged = false;

        const cleanedAuxiliaryEchoes = companionRuntime?.stripAuxiliaryTrackerEchoes?.(message.mes, undefined, activeAgents);
        let currentPromptTransformText = unwrapAssistantResponseWrapper(
            typeof cleanedAuxiliaryEchoes === 'string' ? cleanedAuxiliaryEchoes : message.mes,
        );

        // Neconyan: the tracker sentinel is agent bookkeeping, so it must not survive in the stored
        // chain-of-thought either. The thinking block is shown in the reply, so a lone sentinel line
        // there looks exactly like a failed tracker.
        if (typeof message.extra?.reasoning === 'string') {
            const cleanedReasoning = stripEmptyOutputSentinelLines(message.extra.reasoning);
            if (cleanedReasoning !== message.extra.reasoning) {
                message.extra.reasoning = cleanedReasoning;
                chatStateChanged = true;
                messageDisplayChanged = true;
            }
        }
        const activeSwipeReasoningExtra = message.swipe_info?.[message.swipe_id]?.extra;
        if (activeSwipeReasoningExtra && typeof activeSwipeReasoningExtra.reasoning === 'string') {
            const cleanedSwipeReasoning = stripEmptyOutputSentinelLines(activeSwipeReasoningExtra.reasoning);
            if (cleanedSwipeReasoning !== activeSwipeReasoningExtra.reasoning) {
                activeSwipeReasoningExtra.reasoning = cleanedSwipeReasoning;
                chatStateChanged = true;
                messageDisplayChanged = true;
            }
        }

        // The history baseline is the visible starting text (after the sentinel strip), so Undo never
        // restores a sentinel and a strip-only reply is not recorded as an agent transformation.
        let historyBaselineText = currentPromptTransformText;

        // Neconyan: the sentinel strip is bookkeeping cleanup, not an agent edit, so publish it
        // before the agents run. If a later stage is interrupted, the reply must not keep the
        // sentinel in the chat.
        if (currentPromptTransformText !== message.mes
            && setPostProcessingText(message, currentPromptTransformText, postProcessingTarget)) {
            chatStateChanged = true;
            messageDisplayChanged = true;
        }

        // A refused reply keeps its text, but no after-reply Agent or Companion runs on it.
        let refusedReply = !thinkingRecoveryAgent && messageGenerationSuppressed(message) || shouldSkipAgentsForRefusedReply(currentPromptTransformText);
        if (refusedReply) showRefusedReplyAgentNotice(activeAgents, generationType);

        // A blank reply, or a continuation whose new text is empty, that came back with thinking is written from that thinking
        // first, so the Agents and Companions below run once on the recovered prose. A failed or ineligible recovery leaves
        // the reply untouched by them.
        const continuation = normalizeGenerationType(generationType) === 'continue';
        let historyLinked = false;
        if (continuation && linkExternalEditToTransformHistory(message, { agentName: 'Continued', mode: 'continue', targetText: currentPromptTransformText })) {
            historyLinked = true;
            chatStateChanged = true;
            messageDisplayChanged = true;
        }
        const recoveryDue = Boolean(thinkingRecoveryAgent) && !refusedReply && typeof message.extra?.reasoning === 'string'
            && message.extra.reasoning.trim() !== ''
            && (continuation ? message.extra.reasoning_continuation_empty === true : !currentPromptTransformText.trim());
        if (recoveryDue) {
            // A continuation's prompt carries only this generation's thinking, not the thinking saved by earlier turns.
            const reasoning = continuation && typeof message.extra.reasoning_current === 'string' ? message.extra.reasoning_current : message.extra.reasoning;
            const prefix = continuation ? currentPromptTransformText : '';
            const outcome = message.extra.generation_outcome?.reason === 'reasoning_only' ? null : message.extra.generation_outcome;
            // A continuation is judged by its new text, which is empty; the saved prefix is never the eligibility text.
            // The tool-turn marker, or the system record that holds the tool results right after this reply, excludes it.
            const nextRecord = chat[messageIndex + 1];
            const toolTurn = message.extra.generation_tool_turn === true
                || Array.isArray(message.extra.tool_invocations) && message.extra.tool_invocations.length > 0
                || nextRecord?.is_system === true && Array.isArray(nextRecord.extra?.tool_invocations) && nextRecord.extra.tool_invocations.length > 0;
            const eligible = isThinkingRecoveryEligible({ text: continuation ? '' : currentPromptTransformText, reasoning, outcome,
                unclosed: message.extra.reasoning_unclosed === true,
                finishReason: message.extra.generation_finish_reason,
                toolTurn });
            // A recorded failure for this same thinking is never billed again by a later downstream retry.
            const prior = getAgentExtraValue(message, THINKING_RECOVERY_RUN_EXTRA_KEY);
            const alreadyFailed = prior?.failed === true && prior.reasoning === reasoning && prior.continuation === continuation;
            const recovery = alreadyFailed ? { status: 'already-failed', text: '', failed: true }
                : eligible
                    ? await runThinkingRecoveryAgent(thinkingRecoveryAgent, message, generationType, reasoning, messageIndex,
                        { cancelRevision: operationCancelRevision, isCurrent: isOperationCurrent, continuation, prefix,
                            toolResults: formatToolResults(precedingToolInvocations(chat, messageIndex)) })
                    : { status: 'skipped-not-eligible', text: '' };
            if (!isOperationCurrent()) return;
            const { text: recoveredText, ...recoveryRun } = recovery;
            if (!recoveredText) {
                // A failed or ineligible recovery is recorded once and never retried. No Agent or Companion runs on the
                // reply, but the bookkeeping below still records the interceptor, regex and tracker state.
                setAgentExtraValue(message, THINKING_RECOVERY_RUN_EXTRA_KEY, { ...recoveryRun, failed: true, reasoning, continuation });
                refusedReply = true;
                chatStateChanged = true;
            } else {
                const recoveredReply = continuation ? prefix + recoveredText : recoveredText;
                if (!setPostProcessingText(message, recoveredReply, postProcessingTarget)) return;
                if (message.extra.generation_outcome?.reason === 'reasoning_only') deleteAgentExtraValue(message, 'generation_outcome');
                setContinuationEmptyMarker(message.extra, false);
                setAgentExtraValue(message, THINKING_RECOVERY_RUN_EXTRA_KEY, recoveryRun);
                currentPromptTransformText = recoveredReply;
                historyBaselineText = recoveredReply;
                if (continuation && linkExternalEditToTransformHistory(message, { agentName: 'Continued', mode: 'continue', targetText: recoveredReply })) {
                    historyLinked = true;
                }
                chatStateChanged = true;
                messageDisplayChanged = true;
                if (!await syncPromptTransformMessageStateAsync(message, messageIndex)) return;
                if (!isOperationCurrent()) return;
                // Save the paid prose before any later Agent can fail or the page can reload.
                syncAssistantMessageStateToSwipe(message, messageIndex);
                await saveChatForAgent(getContext(), { deferBackup: false });
                if (!isOperationCurrent()) return;
            }
        }

        const runCompanions = !refusedReply && Boolean(companionRuntime?.runCompanionStage);
        const companionStageArgs = {
            messageIndex,
            message,
            generationType,
            ...(runCompanions ? planGroupCompanionStage(activeAgents, messageIndex, message, generationType) : {}),
        };
        const runPlannedCompanionStage = () => companionRuntime.runCompanionStage({
            ...companionStageArgs,
            activeAgents: (companionStageArgs.activeAgents ?? []).filter(isAgentRuntimeAllowed),
        });
        const concurrentCompanionStage = runCompanions && getGlobalSettings().companionConcurrentWithPostGen
            ? runPlannedCompanionStage().catch(error => {
                console.warn('[InChatAgents] Companion stage failed:', error);
            })
            : null;
        const promptTransformAgents = refusedReply ? [] : getPromptTransformAgentsForMessage(activeAgents, generationType);
        const utilityAgents = refusedReply || isImpersonateGenerationType(generationType)
            ? []
            : activeAgents.filter(agent =>
                !isCompanionAgent(agent) &&
                agent.postProcess?.enabled &&
                agent.postProcess.type !== 'regex' &&
                (
                    agent.phase === 'post' ||
                    agent.phase === 'both' ||
                    agent.postProcess.type === 'extract'
                ),
            );

        const interceptRuns = peekInterceptRunsForMessage(message);
        const promptTransformResult = await runPromptTransformPasses(promptTransformAgents, message, generationType, currentPromptTransformText, messageIndex, {
            cancelRevision: operationCancelRevision,
            stopOnBlocked: true,
            isCurrent: isOperationCurrent,
            failureToastsShown: agentFailureToastsShown.get(message),
            progressToast: true,
        });
        const promptRuns = promptTransformResult.promptRuns;
        if (promptTransformResult.staleTarget || !isOperationCurrent()) return;
        if (promptTransformResult.changed) {
            currentPromptTransformText = promptTransformResult.text;
            chatStateChanged = true;
            messageDisplayChanged = true;
        }

        for (const agent of utilityAgents) {
            if (!isAgentRuntimeAllowed(agent)) {
                continue;
            }
            const postProcess = agent.postProcess;

            switch (postProcess.type) {
                case 'append': {
                    if (!postProcess.appendText) {
                        break;
                    }

                    const appendedText = substituteParams(postProcess.appendText);
                    if (appendedText.trim()) {
                        currentPromptTransformText += appendedText;
                    }
                    break;
                }
            }
        }

        currentPromptTransformText = applyAgentRegexScriptsToText(activeAgents, currentPromptTransformText, {
            characterOverride: message.name,
            includeDisplay: false,
        });
        if (!isOperationCurrent()) return;

        // Commit the actual combined edit once. Per-agent outputs remain diagnostics,
        // while Undo records the text that was really applied (including raw regex and utilities).
        const agentTextChanged = currentPromptTransformText !== historyBaselineText;
        // When no agent changed the words, a Dialogue Colours recolour made during the run is kept.
        const textNeedsCommit = currentPromptTransformText !== message.mes
            && (agentTextChanged || !isDialogueColourOnlyChange(currentPromptTransformText, message.mes));
        if (textNeedsCommit) {
            if (!setPostProcessingText(message, currentPromptTransformText, postProcessingTarget)) return;
            if (agentTextChanged) recordAppliedTransformation(message, historyBaselineText, promptRuns);
            chatStateChanged = true;
            messageDisplayChanged = true;
        }
        const interceptHistoryStored = storePreGenerationInterceptHistory(message, interceptRuns);
        clearInterceptRunsForMessage(message);
        if (interceptHistoryStored) {
            chatStateChanged = true;
            messageDisplayChanged = true;
        }
        const runsChanged = updatePromptTransformRuns(message, promptRuns);
        if (reconcileTrackerMetadata(activeAgents) || runsChanged) {
            chatStateChanged = true;
        }
        if (updateMessageRegexSnapshot(message, activeAgents, generationType)) {
            chatStateChanged = true;
            messageDisplayChanged = true;
        }

        if ((textNeedsCommit || historyLinked || interceptHistoryStored) && !await syncPromptTransformMessageStateAsync(message, messageIndex)) return;
        if (!isOperationCurrent()) return;
        if (chatStateChanged) {
            syncAssistantMessageStateToSwipe(message, messageIndex);
            saveChatDebouncedForAgent({ deferBackup: false });
        }

        if (messageDisplayChanged) {
            scheduleMessageRefresh(messageIndex, message, { deferBackup: true });
        }

        if (concurrentCompanionStage) {
            await concurrentCompanionStage;
        } else if (runCompanions) {
            try {
                await runPlannedCompanionStage();
            } catch (error) {
                console.warn('[InChatAgents] Companion stage failed:', error);
            }
        }
        if (runCompanions && isOperationCurrent()) {
            await runTropeGuardRewriteStage({
                message,
                messageIndex,
                activeAgents,
                generationType,
                isCurrent: isOperationCurrent,
                cancelRevision: operationCancelRevision,
                write: text => setPostProcessingText(message, text, postProcessingTarget),
            });
        }

        // Neconyan: only mark the run as processed once the pipeline is done. Marking it up front
        // turned any interrupted or failed stage into a permanently skipped reply, with no retry
        // and no feedback for the user.
        markPostProcessingRunProcessed(message, runKey, messageIndex, indexRunKey);
        pipelineCompleted = true;
    } catch (error) {
        console.error('[InChatAgents] Agent post-processing failed:', error);
        failureDetail = describeAgentError(error);
        failureOutcomeUnknown = isUnknownProviderOutcome(error);
        if (error?.code === 'GENERATION_BLOCKED' && isOperationCurrent()) {
            // A definite provider block ends this automatic pass, including saved-swipe recovery.
            // Manual reruns and future main requests keep their own eligibility.
            markPostProcessingRunProcessed(message, runKey, messageIndex, indexRunKey);
            syncAssistantMessageStateToSwipe(message, messageIndex);
            pipelineCompleted = true;
            await saveChatForAgent(getContext(), { deferBackup: false });
            if (isOperationCurrent()) showBlockedAgentNotice();
        }
    } finally {
        if (!pipelineCompleted && !alreadyProcessed && agentGenerationCancelRevision === operationCancelRevision
            && !generationStopRequested && postProcessingTarget.valid && chat[messageIndex] === message) {
            // A request whose result is unknown may already have been paid for, so it is never re-sent.
            if (!failureOutcomeUnknown && !messageAutomaticGenerationSuppressed(message) && retryAttempt < POST_PROCESSING_MAX_RETRIES
                && isMessageTargetCurrent(message, postProcessingTarget.state, messageIndex)) {
                schedulePostProcessingRetry(messageIndex, generationType, activationSnapshot, message, {
                    cancelRevision: operationCancelRevision,
                    targetState: postProcessingTarget.state,
                    retryAttempt,
                    failureDetail,
                });
            } else {
                warnPostProcessingInterrupted(message, failureDetail);
            }
        }
        if (postProcessingTargets.get(message) === postProcessingTarget) postProcessingTargets.delete(message);
        if (postProcessingInFlightKeys.get(inFlightKey) === inFlightRun) postProcessingInFlightKeys.delete(inFlightKey);
    }
}

async function onMessageReceived(messageIndex, generationType, generationContext = null) {
    const numericMessageIndex = Number(messageIndex);
    const message = chat[numericMessageIndex];
    const persistClaimedInterceptsOnEarlyExit = async () => {
        if (!message || message.is_user || message.is_system || isNativeRoleplayGeneration || !areAgentsGloballyEnabled()) {
            return;
        }
        if (generationContext && (generationContext.chatId !== getCurrentSnapshotChatId() || generationContext.cancelRevision !== agentGenerationCancelRevision)) {
            return;
        }
        claimPendingInterceptRunsForMessage(message, generationContext ?? getAgentGenerationContext());
        const interceptRuns = peekInterceptRunsForMessage(message);
        if (storePreGenerationInterceptHistory(message, interceptRuns)) {
            clearInterceptRunsForMessage(message);
            syncAssistantMessageStateToSwipe(message, numericMessageIndex);
            await syncPromptTransformMessageStateAsync(message, numericMessageIndex);
            saveChatDebouncedForAgent({ deferBackup: false });
            scheduleMessageRefresh(numericMessageIndex, message, { deferBackup: true });
        } else {
            clearInterceptRunsForMessage(message);
        }
    };
    if (automaticGenerationSuppressed(generationContext ?? getAgentGenerationContext()) || messageAutomaticGenerationSuppressed(message)) {
        await persistClaimedInterceptsOnEarlyExit();
        clearDeferredPostProcessing(numericMessageIndex);
        return;
    }
    if (isNativeRoleplayGeneration || !areAgentsGloballyEnabled()) {
        return;
    }

    if (isGreetingGenerationType(generationType)) {
        swipeNavigationPending = false;
        clearDeferredPostProcessing(numericMessageIndex);
        return;
    }

    if (postProcessingInvalidatedByChatChange || isCurrentGenerationChatStale()) {
        discardPostProcessingInvalidatedByChatChange();
        return;
    }

    if (!isAssistantPostProcessingGenerationType(generationType)) {
        return;
    }

    if (!message || message.is_user || message.is_system) {
        return;
    }

    if (generationContext && (generationContext.chatId !== getCurrentSnapshotChatId() || generationContext.cancelRevision !== agentGenerationCancelRevision)) return;
    const record = claimPendingInterceptRunsForMessage(message, generationContext ?? getAgentGenerationContext());
    const activationSnapshot = record.snapshot;

    ensureMessageRegexSnapshot(numericMessageIndex, generationType, activationSnapshot);

    if (generationStopRequested || wasStreamingMessageStopped(numericMessageIndex)) {
        await persistClaimedInterceptsOnEarlyExit();
        clearDeferredPostProcessing(numericMessageIndex);
        return;
    }

    if (isStreamingMessageStillActive(numericMessageIndex)) {
        deferPostProcessing(numericMessageIndex, generationType, activationSnapshot);
        return;
    }

    if (isMainGenerationStillActive()) {
        deferPostProcessing(numericMessageIndex, generationType, activationSnapshot);
        return;
    }

    // The host awaits this listener before it releases Send, so a pass started
    // while it still holds the send must run from the queue, not inline. A
    // streamed reply unlocks the UI first, but its processor is still
    // finalising this message and holds the send until the listener returns.
    if (document.body?.dataset?.generating === 'true' || getStreamingTarget(numericMessageIndex)) {
        deferPostProcessing(numericMessageIndex, generationType, activationSnapshot);
        return;
    }

    clearDeferredPostProcessing(numericMessageIndex);

    await processReceivedMessage(numericMessageIndex, generationType, activationSnapshot);
    clearPostGenerationStateAfterCompletion();
}

function onStreamTokenReceived() {
    if (!areAgentsGloballyEnabled()) {
        return;
    }

    const liveStreamingProcessor = streamingProcessor;
    if (!liveStreamingProcessor || liveStreamingProcessor.type === 'impersonate') {
        return;
    }

    const numericMessageIndex = Number(liveStreamingProcessor.messageId);
    if (!Number.isInteger(numericMessageIndex) || numericMessageIndex < 0) {
        return;
    }

    const generationType = pendingGenerationSnapshot?.generationType
        ?? currentMainGenerationType
        ?? liveStreamingProcessor.type;

    // STREAM_TOKEN_RECEIVED fires before the host paints this tick. Clean the live
    // result here rather than waiting for the post-generation agent pipeline.
    liveStreamingProcessor.result = stripEmptyOutputSentinelLines(liveStreamingProcessor.result);

    // The snapshot only depends on the active agents and the generation, so one pass
    // per message per generation is enough. Rebuilding it on every token re-cloned
    // and re-hashed every regex script well before the stream frame limiter ran.
    const message = chat[numericMessageIndex];
    const stored = message ? streamRegexSnapshots.get(message) : null;
    if (stored?.processor === liveStreamingProcessor && stored.generationType === generationType) {
        return;
    }

    ensureMessageRegexSnapshot(
        numericMessageIndex,
        generationType,
        pendingGenerationSnapshot,
        { refresh: false, save: false },
    );

    if (message) {
        streamRegexSnapshots.set(message, { processor: liveStreamingProcessor, generationType });
    }
}

async function onCharacterMessageRendered(messageIndex, generationType, generationContext = null) {
    const numericMessageIndex = Number(messageIndex);
    const message = chat[numericMessageIndex];

    if (isGreetingGenerationType(generationType)) {
        swipeNavigationPending = false;
        if (shouldRefreshTransformHistoryUi(numericMessageIndex, message)) {
            scheduleMessageRefresh(numericMessageIndex, message);
        }
        return;
    }

    if (swipeNavigationPending) {
        swipeNavigationPending = false;
        if (shouldRefreshTransformHistoryUi(numericMessageIndex, message)) {
            scheduleMessageRefresh(numericMessageIndex, message);
        }
        return;
    }

    if (shouldRefreshTransformHistoryUi(numericMessageIndex, message)) {
        scheduleMessageRefresh(numericMessageIndex, message);
    }

    const claimed = message && claimedInterceptRunsByMessage.get(message);
    await onMessageReceived(messageIndex, generationType, generationContext ?? claimed?.origin);
}

async function onMessageEdited(messageIndex) {
    const message = chat[messageIndex];
    if (!message) return;
    invalidateMessageTarget(message);
    deleteAgentExtraValue(message, PROMPT_TRANSFORM_REDO_KEY);
    if (!areAgentsGloballyEnabled()) {
        if (linkExternalEditToTransformHistory(message)) saveChatDebouncedForAgent();
        return;
    }

    const snapshot = getAgentExtraValue(message, MESSAGE_EXTRA_KEY);
    let changed = false;
    if (snapshot) {
        const agents = (snapshot.activeAgentIds ?? []).map(getAgentById).filter(Boolean);
        const text = applyAgentRegexScriptsToText(agents, message.mes, { characterOverride: message.name, isEdit: true, includeDisplay: false });
        changed = text !== message.mes;
        message.mes = text;
        snapshot.edited = true;
        setAgentExtraValue(message, MESSAGE_EXTRA_KEY, snapshot);
    }
    const historyLinked = linkExternalEditToTransformHistory(message);
    const metadataChanged = reconcileTrackerMetadata();
    if (changed && !await syncPromptTransformMessageStateAsync(message, messageIndex)) return;
    if (snapshot || metadataChanged || historyLinked) saveChatDebouncedForAgent();
    if (changed || historyLinked) scheduleMessageRefresh(messageIndex, message);
}

async function runPromptTransformAgentsForText(promptTransformAgents, initialText, generationType, { messageContext = {}, cancelRevision = null, stopOnFailure = false, runtimeAgents = [], recentChatEndIndex = null, executionMode = getGlobalSettings().appendAgentsExecutionMode } = {}) {
    const message = {
        mes: initialText,
        name: getUserMessageName(),
        is_user: true,
        is_system: false,
        extra: {},
        ...messageContext,
    };
    const promptRuns = [];
    const initialPromptTransformText = unwrapAssistantResponseWrapper(initialText);
    const isCancelled = () => (cancelRevision !== null && agentGenerationCancelRevision !== cancelRevision) || !runtimeAgents.every(isAgentRuntimeAllowed);
    const cancelledResult = () => ({
        promptRuns,
        text: initialPromptTransformText,
        changed: false,
        cancelled: true,
    });
    const failedResult = () => ({
        promptRuns,
        text: initialPromptTransformText,
        changed: false,
        failed: true,
    });
    const result = await runPromptTransformPasses(promptTransformAgents, message, generationType, initialText, null, {
        cancelRevision,
        runtimeAgents,
        stopOnFailure,
        recentChatEndIndex,
        executionMode,
    });
    promptRuns.push(...result.promptRuns);
    if (result.cancelled || isCancelled()) {
        return cancelledResult();
    }
    if (stopOnFailure && result.failed) {
        return failedResult();
    }

    return {
        promptRuns,
        text: result.text,
        changed: result.changed,
    };
}

/**
 * Runs the post passes of every enabled inline agent that opted into companion-output
 * targeting (prompt pass first, agent regex second) against a completed companion result.
 * The caller stores the returned text back into the companion result so downstream
 * consumers (panel display, feedback injection, dependent companions) all see it.
 * @param {object} companionAgent The companion whose output is being transformed
 * @param {string} initialText The companion result content
 * @param {{ messageIndex?: number, cancelRevision?: number }} [options]
 * @returns {Promise<{ text: string, changed: boolean, cancelled?: boolean }>}
 */
export async function runCompanionOutputPostPasses(companionAgent, initialText, { messageIndex = -1, cancelRevision = getAgentGenerationCancelRevision() } = {}) {
    const baseText = String(initialText ?? '');
    if (!baseText.trim()) {
        return { text: baseText, changed: false };
    }

    const isCancelled = () => agentGenerationCancelRevision !== cancelRevision || !isAgentRuntimeAllowed(companionAgent);
    if (isCancelled()) {
        return { text: baseText, changed: false, cancelled: true };
    }

    const transformers = getCompanionOutputPostPassAgents(companionAgent);
    if (transformers.length === 0) {
        return { text: baseText, changed: false };
    }

    const sourceMessage = chat[Number(messageIndex)] ?? null;
    const characterName = String(sourceMessage?.name ?? '').trim();
    let currentText = baseText;
    let changed = false;

    const promptAgents = getPromptTransformAgents(transformers);
    if (promptAgents.length > 0) {
        const promptResult = await runPromptTransformAgentsForText(
            promptAgents,
            currentText,
            COMPANION_OUTPUT_GENERATION_TYPE,
            {
                messageContext: characterName ? { name: characterName } : {},
                recentChatEndIndex: sourceMessage ? Number(messageIndex) + 1 : 0,
                cancelRevision,
                stopOnFailure: true,
                runtimeAgents: [companionAgent],
            },
        );
        if (promptResult.cancelled || isCancelled()) {
            return { text: baseText, changed: false, cancelled: true };
        }
        if (promptResult.failed) {
            const failure = promptResult.promptRuns.find(run => run?.status === 'error');
            throw new Error(failure?.error || uiText('Companion output prompt transform failed.'));
        }

        currentText = promptResult.text;
        changed = changed || promptResult.changed;
    }

    if (isCancelled()) {
        return { text: baseText, changed: false, cancelled: true };
    }

    const regexAgents = transformers.filter(agent => getAgentRegexScripts(agent).length > 0);
    if (regexAgents.length > 0) {
        const regexText = applyAgentRegexScriptsToText(regexAgents, currentText, { characterOverride: characterName });
        if (regexText !== currentText) {
            currentText = regexText;
            changed = true;
        }
    }

    return { text: currentText, changed };
}

async function runContextInterceptAgent(agent, currentContextText, generationType, contextFormat, options = {}) {
    let diagnosticHandle = null, diagnosticOutcome = 'done';
    try { diagnosticHandle = globalThis.NeconyanCrashDiagnostics?.beginAgent?.({ id: agent.id, sourceTemplateId: agent.sourceTemplateId, phase: options.timing === POST_MAIN_GENERATION_INTERCEPT_TIMING ? 'post' : 'pre' }); } catch { /* Optional diagnostics. */ }
    try {
        const timing = options.timing === POST_MAIN_GENERATION_INTERCEPT_TIMING
            ? POST_MAIN_GENERATION_INTERCEPT_TIMING
            : PRE_GENERATION_INTERCEPT_TIMING;
        const beforeText = normalizeContentText(currentContextText);
        const applyMode = ['wrap', 'patch'].includes(String(agent?.preProcess?.applyMode))
            ? String(agent.preProcess.applyMode)
            : 'replace';
        const profileId = resolveAgentConnectionProfile(agent);
        const baseResult = {
            agentId: agent.id,
            agentName: agent.name,
            applyMode,
            timing,
            contextFormat,
            changed: false,
            beforeText,
            afterText: beforeText,
            outputText: '',
            profileId: '',
            runner: 'none',
            timestamp: new Date().toISOString(),
        };
        const expandedPrompt = substituteParams(agent.prompt, {
            original: currentContextText,
            dynamicMacros: buildPromptDynamicMacros(currentContextText, null, agent, generationType),
        }).trim();

        const runtimeAllowed = isAgentRuntimeAllowed(agent);
        if (!runtimeAllowed || !expandedPrompt || !currentContextText.trim()) {
            return {
                ...baseResult,
                status: runtimeAllowed ? 'skipped-empty-prompt' : 'skipped-runtime-filter',
            };
        }

        const helperRequest = appendConfiguredHelperPrefillMessages(
            buildContextInterceptMessages(expandedPrompt, currentContextText, generationType, contextFormat, timing, applyMode),
        );
        const cancelRevision = agentGenerationCancelRevision;
        const skipChanges = timing === POST_MAIN_GENERATION_INTERCEPT_TIMING && Boolean(options?.skipChanges);
        const showRunningToast = skipChanges || shouldShowPreInterceptNotifications(agent);
        const runningToast = showRunningToast
            ? showPromptTransformRunningToast(agent, applyMode, profileId, {
                kind: timing === POST_MAIN_GENERATION_INTERCEPT_TIMING ? 'postMainIntercept' : 'preIntercept',
                applyMode,
                skipChanges,
                onCancel: skipChanges ? options?.onCancel : null,
            })
            : null;

        try {
            const response = await requestPromptTransform(
                agent,
                helperRequest.promptMessages,
                normalizePreProcessMaxTokens(agent.preProcess?.maxTokens),
                {
                    allowAssistantPrefillTail: helperRequest.allowAssistantPrefillTail, diagnosticHandle, fallbackOnRefusal: true,
                    acceptOutput: output => !isGuardedRefusal(unwrapContextInterceptOutput(output).trim(), currentContextText),
                },
            );

            if (agentGenerationCancelRevision !== cancelRevision || !isAgentRuntimeAllowed(agent)) {
                return {
                    ...baseResult,
                    status: agentGenerationCancelRevision !== cancelRevision ? 'cancelled' : 'skipped-runtime-filter',
                    profileId: response.profileId,
                    runner: response.runner,
                };
            }

            if (response.lengthLimited) {
                return { ...baseResult, status: 'truncated', profileId: response.profileId, runner: response.runner };
            }

            const outputText = unwrapContextInterceptOutput(response.output).trim();

            if (isGuardedRefusal(outputText, currentContextText)) {
                console.warn(`[InChatAgents] intercept agent "${agent.name}" refused; the original text was kept.`);
                return { ...baseResult, status: 'refused', profileId: response.profileId, runner: response.runner };
            }

            if (!outputText) {
                console.warn(`[InChatAgents] pre-generation intercept agent "${agent.name}" returned an empty response.`);
                return {
                    ...baseResult,
                    status: 'empty-response',
                    profileId: response.profileId,
                    runner: response.runner,
                };
            }

            return {
                ...baseResult,
                status: 'changed',
                changed: true,
                outputText,
                profileId: response.profileId,
                runner: response.runner,
            };
        } catch (error) {
            if (agentGenerationCancelRevision !== cancelRevision || generationStopRequested || isAbortSignalTriggered(error)) {
                return {
                    ...baseResult,
                    status: 'cancelled',
                    profileId,
                    runner: 'cancelled',
                };
            }

            throw error;
        } finally {
            clearPromptTransformRunningToast(runningToast);
        }
    } catch (error) { diagnosticOutcome = error?.name === 'AbortError' ? 'cancel' : 'error'; throw error; } finally { try { globalThis.NeconyanCrashDiagnostics?.endAgent?.(diagnosticHandle, diagnosticOutcome); } catch { /* Optional diagnostics. */ } }
}

function getGenerationContextSnapshot(generationType = null) {
    const normalizedGenerationType = normalizeGenerationType(generationType ?? currentMainGenerationType);

    if (pendingGenerationSnapshot?.generationType === normalizedGenerationType) {
        return cloneActivationSnapshot(pendingGenerationSnapshot, normalizedGenerationType);
    }

    return buildActivationSnapshot(normalizedGenerationType);
}

async function runPreGenerationInterceptorsOnText(initialContextText, generationType, contextFormat) {
    if (!areAgentsGloballyEnabled()) {
        return { text: initialContextText, runs: [] };
    }

    let currentContextText = String(initialContextText ?? '');
    if (!currentContextText.trim()) {
        return { text: currentContextText, runs: [] };
    }

    const activationSnapshot = getGenerationContextSnapshot(generationType);
    const interceptAgents = getPreGenerationInterceptAgents(getSnapshotAgents(activationSnapshot));
    if (interceptAgents.length === 0) {
        return { text: currentContextText, runs: [] };
    }

    const runs = [];
    for (const agent of interceptAgents) {
        if (generationStopRequested) {
            break;
        }

        try {
            const result = await runContextInterceptAgent(agent, currentContextText, activationSnapshot.generationType, contextFormat);
            if (result.status !== 'changed') {
                runs.push(result);
                if (result.status === 'cancelled') {
                    break;
                }
                continue;
            }

            currentContextText = applyContextInterceptText(currentContextText, result.outputText, agent.preProcess);
            result.afterText = currentContextText;
            result.changed = result.afterText !== result.beforeText;
            result.status = result.changed ? 'changed' : 'unchanged';
            runs.push(result);
        } catch (error) {
            console.warn(`[InChatAgents] Pre-generation intercept agent "${agent.name}" failed. Leaving context unchanged for this agent.`, error);
            runs.push({
                agentId: agent.id,
                agentName: agent.name,
                applyMode: ['wrap', 'patch'].includes(String(agent?.preProcess?.applyMode)) ? String(agent.preProcess.applyMode) : 'replace',
                timing: PRE_GENERATION_INTERCEPT_TIMING,
                contextFormat,
                changed: false,
                status: 'error',
                error: describeAgentError(error),
                beforeText: currentContextText,
                afterText: currentContextText,
                outputText: '',
                profileId: '',
                runner: 'error',
                timestamp: new Date().toISOString(),
            });
        }
    }

    return { text: currentContextText, runs };
}

function getContextInterceptChatRole(agent) {
    switch (Number(agent?.injection?.role)) {
        case extension_prompt_roles.USER:
            return 'user';
        case extension_prompt_roles.ASSISTANT:
            return 'assistant';
        default:
            return 'system';
    }
}

function insertContextInterceptChatMessage(chatMessages, content, agent) {
    const message = {
        role: getContextInterceptChatRole(agent),
        content,
    };

    if (agent?.preProcess?.wrapPosition === 'before') {
        chatMessages.unshift(message);
    } else {
        chatMessages.push(message);
    }
}

async function runPreGenerationInterceptorsOnChat(initialChatMessages, generationType) {
    if (!areAgentsGloballyEnabled()) {
        return { chat: initialChatMessages, runs: [] };
    }

    let currentChatMessages = Array.isArray(initialChatMessages) ? [...initialChatMessages] : [];
    if (currentChatMessages.length === 0) {
        return { chat: currentChatMessages, runs: [] };
    }

    const activationSnapshot = getGenerationContextSnapshot(generationType);
    const interceptAgents = getPreGenerationInterceptAgents(getSnapshotAgents(activationSnapshot));
    if (interceptAgents.length === 0) {
        return { chat: currentChatMessages, runs: [] };
    }

    const runs = [];
    for (const agent of interceptAgents) {
        if (generationStopRequested) {
            break;
        }

        const contextText = serializeChatContext(currentChatMessages);
        let result = null;

        try {
            result = await runContextInterceptAgent(agent, contextText, activationSnapshot.generationType, 'chat');
            if (result.status !== 'changed') {
                runs.push(result);
                if (result.status === 'cancelled') {
                    break;
                }
                continue;
            }

            if (agent.preProcess?.applyMode === 'wrap') {
                insertContextInterceptChatMessage(
                    currentChatMessages,
                    `${String(agent.preProcess?.wrapPrefix ?? '')}${result.outputText}${String(agent.preProcess?.wrapSuffix ?? '')}`,
                    agent,
                );
                result.afterText = serializeChatContext(currentChatMessages);
                result.changed = result.afterText !== result.beforeText;
                result.status = result.changed ? 'changed' : 'unchanged';
                result.role = getContextInterceptChatRole(agent);
                runs.push(result);
                continue;
            }

            if (agent.preProcess?.applyMode === 'patch') {
                insertContextInterceptChatMessage(currentChatMessages, buildPatchTaggedText(result.outputText, agent.preProcess), agent);
                result.afterText = serializeChatContext(currentChatMessages);
                result.changed = result.afterText !== result.beforeText;
                result.status = result.changed ? 'changed' : 'unchanged';
                result.role = getContextInterceptChatRole(agent);
                runs.push(result);
                continue;
            }

            currentChatMessages = parseChatContext(result.outputText);
            result.afterText = serializeChatContext(currentChatMessages);
            result.changed = result.afterText !== result.beforeText;
            result.status = result.changed ? 'changed' : 'unchanged';
            runs.push(result);
        } catch (error) {
            console.warn(`[InChatAgents] Pre-generation intercept agent "${agent.name}" failed. Leaving chat context unchanged for this agent.`, error);
            runs.push({
                agentId: agent.id,
                agentName: agent.name,
                applyMode: ['wrap', 'patch'].includes(String(agent?.preProcess?.applyMode)) ? String(agent.preProcess.applyMode) : 'replace',
                timing: PRE_GENERATION_INTERCEPT_TIMING,
                contextFormat: 'chat',
                changed: false,
                status: 'error',
                error: describeAgentError(error),
                beforeText: contextText,
                afterText: contextText,
                outputText: normalizeContentText(result?.outputText),
                profileId: result?.profileId ?? '',
                runner: result?.runner ?? 'error',
                timestamp: result?.timestamp ?? new Date().toISOString(),
            });
        }
    }

    return { chat: currentChatMessages, runs };
}

async function runPostMainGenerationInterceptorsOnText(initialOutputText, generationType, options = {}) {
    if (!areAgentsGloballyEnabled()) {
        return { text: initialOutputText, runs: [], cancelled: false };
    }

    let currentOutputText = String(initialOutputText ?? '');
    if (!currentOutputText.trim()) {
        return { text: currentOutputText, runs: [], cancelled: false };
    }

    if (generationStopRequested) {
        return { text: currentOutputText, runs: [], cancelled: true };
    }

    const activationSnapshot = options?.activationSnapshot
        ? cloneActivationSnapshot(options.activationSnapshot, generationType)
        : getGenerationContextSnapshot(generationType);
    const interceptAgents = getPostMainGenerationInterceptAgents(getSnapshotAgents(activationSnapshot));
    if (interceptAgents.length === 0) {
        return { text: currentOutputText, runs: [], cancelled: false };
    }
    // The after-reply pass shows the refusal notice once the reply is on screen.
    if (shouldSkipAgentsForRefusedReply(currentOutputText)) {
        return { text: currentOutputText, runs: [], cancelled: false };
    }

    const runs = [];
    for (const agent of interceptAgents) {
        if (generationStopRequested) {
            return { text: currentOutputText, runs, cancelled: true };
        }

        try {
            const result = await runContextInterceptAgent(
                agent,
                currentOutputText,
                activationSnapshot.generationType,
                'text',
                {
                    timing: POST_MAIN_GENERATION_INTERCEPT_TIMING,
                    skipChanges: Boolean(options?.skipChanges),
                    onCancel: options?.onCancel,
                },
            );

            if (generationStopRequested || result.status === 'cancelled') {
                runs.push({ ...result, status: 'cancelled', changed: false, afterText: currentOutputText });
                return { text: currentOutputText, runs, cancelled: true };
            }

            if (result.status !== 'changed') {
                runs.push(result);
                continue;
            }

            currentOutputText = applyContextInterceptText(currentOutputText, result.outputText, agent.preProcess);
            result.afterText = currentOutputText;
            result.changed = result.afterText !== result.beforeText;
            result.status = result.changed ? 'changed' : 'unchanged';
            runs.push(result);
        } catch (error) {
            console.warn(`[InChatAgents] Post-main intercept agent "${agent.name}" failed. Leaving generated output unchanged for this agent.`, error);
            runs.push({
                agentId: agent.id,
                agentName: agent.name,
                applyMode: ['wrap', 'patch'].includes(String(agent?.preProcess?.applyMode)) ? String(agent.preProcess.applyMode) : 'replace',
                timing: POST_MAIN_GENERATION_INTERCEPT_TIMING,
                contextFormat: 'text',
                changed: false,
                status: 'error',
                error: describeAgentError(error),
                beforeText: currentOutputText,
                afterText: currentOutputText,
                outputText: '',
                profileId: '',
                runner: 'error',
                timestamp: new Date().toISOString(),
            });

            if (generationStopRequested) {
                return { text: currentOutputText, runs, cancelled: true };
            }
        }
    }

    return { text: currentOutputText, runs, cancelled: false };
}

function buildPostMainInterceptReviewPopupContent(text) {
    return `
        <div class="ica--post-main-intercept-review">
            <p>Review the main output before it is shown in chat.</p>
            <pre class="ica--post-main-intercept-review-output"><code>${escapeToastHtml(text)}</code></pre>
        </div>
    `;
}

async function showPostMainInterceptReviewPopup(text) {
    const popupContent = buildPostMainInterceptReviewPopupContent(text);
    const result = await callGenericPopup(popupContent, POPUP_TYPE.TEXT, '', {
        wide: true,
        large: true,
        allowVerticalScrolling: true,
        okButton: false,
        cancelButton: false,
        customButtons: [
            {
                text: 'Skip intercept',
                result: POPUP_RESULT.CUSTOM1,
                classes: ['menu_button_primary'],
            },
            {
                text: 'Continue intercept',
                result: POPUP_RESULT.CUSTOM2,
                classes: ['menu_button_primary'],
            },
        ],
    });

    return result === POPUP_RESULT.CUSTOM2;
}

function getPostMainGenerationInterceptorsForGeneration(generationType) {
    if (!areAgentsGloballyEnabled()) {
        return [];
    }

    const activationSnapshot = getGenerationContextSnapshot(generationType);
    return getPostMainGenerationInterceptAgents(getSnapshotAgents(activationSnapshot));
}

function isAuxiliaryOrStaleRequest(eventData) {
    return eventData?.isAuxiliaryGeneration || eventData?.type === 'quiet'
        || (eventData?.generationContext && !isInterceptOriginCurrent(eventData.generationContext));
}

async function onGenerateAfterCombinePrompts(eventData) {
    if (eventData?.dryRun || isAuxiliaryOrStaleRequest(eventData) || !isGenerationInProgress) {
        return;
    }

    if (!eventData || typeof eventData.prompt !== 'string') {
        return;
    }

    const origin = getAgentGenerationContext();
    const result = await runPreGenerationInterceptorsOnText(
        eventData.prompt,
        currentMainGenerationType,
        'text',
    );
    if (!isInterceptOriginCurrent(origin)) {
        return;
    }

    eventData.prompt = result.text;
    getGenerationRecord(origin, true).runs.push(...result.runs);
}

async function onChatCompletionPromptReady(eventData) {
    if (eventData?.dryRun || isAuxiliaryOrStaleRequest(eventData) || !isGenerationInProgress) {
        return;
    }

    if (!eventData || !Array.isArray(eventData.chat)) {
        return;
    }

    const originalChat = eventData.chat;
    const origin = getAgentGenerationContext();
    const result = await runPreGenerationInterceptorsOnChat(originalChat, currentMainGenerationType);
    if (!isInterceptOriginCurrent(origin)) {
        return;
    }

    const nextChat = result.chat;
    getGenerationRecord(origin, true).runs.push(...result.runs);
    if (nextChat === originalChat || !result.runs.some(run => run.changed)) {
        return;
    }

    originalChat.splice(0, originalChat.length, ...nextChat);
    eventData.chat = originalChat;
    eventData.chatChanged = true;
}

async function onGenerationOutputBufferingDecision(eventData) {
    if (!eventData || eventData.dryRun || isAuxiliaryOrStaleRequest(eventData) || !isGenerationInProgress) {
        return;
    }

    const interceptAgents = getPostMainGenerationInterceptorsForGeneration(eventData.type ?? currentMainGenerationType);
    if (interceptAgents.length > 0) {
        eventData.hasPostMainInterceptors = true;
        if (interceptAgents.some(shouldShowPreInterceptNotifications) || shouldShowPostMainInterceptMessageFirst()) {
            showInitialGenerationToast();
        }
    }
}

async function onMainGenerationOutputReady(eventData) {
    if (!eventData || eventData.dryRun || isAuxiliaryOrStaleRequest(eventData)) {
        return;
    }

    clearInitialGenerationToast();

    if (generationStopRequested) {
        eventData.cancelled = true;
        return;
    }

    if (!isGenerationInProgress || typeof eventData.text !== 'string') {
        return;
    }

    const generationType = eventData.type ?? currentMainGenerationType;
    const activationSnapshot = getGenerationContextSnapshot(generationType);
    const interceptAgents = getPostMainGenerationInterceptAgents(getSnapshotAgents(activationSnapshot));
    if (interceptAgents.length === 0 || shouldSkipAgentsForRefusedReply(eventData.text)) {
        return;
    }

    const origin = getAgentGenerationContext();
    const shouldShowMessageFirst = shouldShowPostMainInterceptMessageFirst();
    if (shouldShowMessageFirst) {
        const runPostMainIntercepts = await showPostMainInterceptReviewPopup(eventData.text);
        if (generationStopRequested || !isInterceptOriginCurrent(origin)) {
            eventData.cancelled = true;
            return;
        }

        if (!runPostMainIntercepts) {
            return;
        }
    }

    // Agents get the reply from before the user's regex rules; the caller runs the rules once on what they return.
    const source = eventData.getTextBeforeRegex?.() ?? eventData.text;
    const result = await runPostMainGenerationInterceptorsOnText(source, generationType, {
        activationSnapshot,
        skipChanges: false,
    });
    if (!isInterceptOriginCurrent(origin)) {
        eventData.cancelled = true;
        return;
    }

    getGenerationRecord(origin, true).runs.push(...result.runs);

    if (result.cancelled || generationStopRequested) {
        eventData.cancelled = true;
        return;
    }

    if (result.text !== source) {
        eventData.text = result.text;
        eventData.needsRegex = Boolean(eventData.getTextBeforeRegex);
    }
}

async function onImpersonateReady(text = '', eventData = {}) {
    // Impersonation saves no message to carry its outcome, and a request that began before the
    // Agents started has no identity to suppress, so the event brings the outcome itself.
    if (isAuxiliaryOrStaleRequest(eventData) || automaticGenerationSuppressed(getAgentGenerationContext())
        || messageGenerationSuppressed({ extra: { generation_outcome: eventData?.generationOutcome } }) || !areAgentsGloballyEnabled()) {
        return;
    }

    const textarea = document.querySelector('#send_textarea');
    if (!textarea) {
        return;
    }

    const textareaTextAtStart = normalizeContentText(textarea.value);
    const eventText = normalizeContentText(text);
    const initialText = textareaTextAtStart || eventText;
    if (!initialText.trim()) {
        return;
    }

    const activationSnapshot = pendingGenerationSnapshot?.generationType === IMPERSONATE_GENERATION_TYPE
        ? cloneActivationSnapshot(pendingGenerationSnapshot, IMPERSONATE_GENERATION_TYPE)
        : buildActivationSnapshot(IMPERSONATE_GENERATION_TYPE);
    const activeAgents = getSnapshotAgents(activationSnapshot);
    const promptTransformAgents = getPromptTransformAgentsForImpersonate(activeAgents);
    const regexAgents = getRegexAgentsForImpersonate(activeAgents);
    if (promptTransformAgents.length === 0 && regexAgents.length === 0) {
        return;
    }

    // Impersonate produces user-side text; rewrite only the composer value, never the last assistant swipe.
    let transformedText = initialText;
    let changed = false;
    const cancelRevision = agentGenerationCancelRevision;
    const origin = getAgentGenerationContext();

    if (promptTransformAgents.length > 0) {
        const result = await runPromptTransformAgentsForText(promptTransformAgents, transformedText, IMPERSONATE_GENERATION_TYPE, { cancelRevision });
        if (result.cancelled || !isInterceptOriginCurrent(origin)) {
            return;
        }
        transformedText = result.text;
        changed = changed || result.changed;
    }

    if (regexAgents.length > 0) {
        const regexText = applyAgentRegexScriptsToText(regexAgents, transformedText, { characterOverride: getUserMessageName() });
        if (regexText !== transformedText) {
            transformedText = regexText;
            changed = true;
        }
    }

    if (!changed) {
        return;
    }

    if (normalizeContentText(textarea.value) !== textareaTextAtStart) {
        toastr.warning('Skipped applying the impersonation post passes because the input changed while they were running.', 'In-Chat Agents');
        return;
    }

    textarea.value = transformedText;
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
}

async function onMessageSwiped(data) {
    // `MESSAGE_SWIPED` fires during swipe navigation before any overswipe generation starts.
    // Re-running prompt-transform / append agents here mutates the current swipe again,
    // which makes prompt-transform agents fire just from browsing swipes.
    // Real swipe generations are handled later by `MESSAGE_RECEIVED`.
    swipeNavigationPending = true;
    invalidateMessageTarget(chat[Number(data)]);
    if (!isGenerationInProgress) {
        // A swipe changes the message revision, so leftover recovery state from an earlier
        // generation would treat the swiped-to reply as new and run every agent on it.
        pendingGenerationSnapshot = null;
        clearLatestAssistantPostProcessingFallback();
        clearPostGenerationRecoveryCheck();
        clearDeferredPostProcessing(Number(data));
    }
    if (reconcileTrackerMetadata()) saveChatDebouncedForAgent();
}

function onMessageSwipeDeleted(data) {
    invalidateMessageTarget(chat[Number(data?.messageId)]);
    pendingGenerationSnapshot = null;
    clearLatestAssistantPostProcessingFallback();
    clearPostGenerationRecoveryCheck();
    clearDeferredPostProcessing(Number(data?.messageId));
    if (reconcileTrackerMetadata()) saveChatDebouncedForAgent();
}

/**
 * Handles CHAT_COMPLETION_SETTINGS_READY for tool-category agents.
 * Strips tools on the final recursion pass to force narrative output.
 * Tools must stay in OpenAI format here: the server backends convert
 * per-provider themselves (e.g. sendClaudeRequest filters on
 * tool.type === 'function'), so any client-side format conversion would
 * make the server drop every tool.
 * @param {object} data Generation data being prepared for the API call
 */
function onChatCompletionSettingsReady(data, request = {}) {
    if (isAuxiliaryOrStaleRequest(request) || !areAgentsGloballyEnabled() || agentRegisteredToolNames.size === 0) {
        return;
    }

    const recurseLimit = ToolManager.RECURSE_LIMIT ?? 5;
    if (toolRecursionDepth >= recurseLimit - 1) {
        delete data.tools;
        delete data.tool_choice;
        return;
    }

    // "Require tool use on every response": force only the first pass of a
    // turn. Forcing recursive passes too would make every turn consume the
    // whole recursion budget before the model may write its reply.
    if (toolRecursionDepth === 0 && getPathfinderRuntimeAgent()) {
        const forcedToolChoice = getForcedToolChoice(data.chat_completion_source, data.model);
        if (forcedToolChoice) {
            data.tool_choice = forcedToolChoice;
        }
    }
}

/**
 * Handles WORLDINFO_ENTRIES_LOADED for tool-category agents.
 * Pawthfinder now leaves native World Info activation intact and de-dupes its
 * own injected retrieval context against naturally activated entries instead.
 * @param {object} data World info data with globalLore, characterLore, etc.
 */
function onWorldInfoEntriesLoaded(data) {
    void data;
}

function recordActiveLore(entries) {
    if (!isGenerationInProgress || !Array.isArray(entries)) return;
    setPreparedActiveLore(getCurrentChatId(), entries.map(entry => String(entry?.content ?? '').trim()).filter(Boolean).join('\n\n'));
}

async function onWorldInfoActivated(entries, generationContext) {
    const run = pathfinderRetrievalRun;
    // Native activation is emitted after retrieval, before either prompt builder
    // reads extension prompts. Untagged events cannot identify overlapping scans.
    if (!isGenerationInProgress || !run?.isCurrent()
        || !run.result?.success || run.nativeApplied || run.skipWIAN || !Array.isArray(entries)
        || generationContext?.runId !== run.runId || generationContext?.chatId !== run.chatId
        || generationContext?.cancelRevision !== run.cancelRevision) {
        return;
    }
    run.nativeApplied = true;
    await injectPathfinderRetrieval(run.result, run.writePrompt, extension_prompt_types, extension_prompt_roles, entries);
}

let _onChatChangedToolSync = false;

function onChatChangedToolSync() {
    pendingGenerationRecords.clear();
    chatLoadRevision++;
    pathfinderChatSyncRevision++;
    clearPendingPostProcessingForChatChange();
    resetAutoSummaryCount();
    if (reconcileTrackerMetadata()) saveChatDebouncedForAgent();

    if (!areAgentsGloballyEnabled()) {
        syncToolAgentRegistrations();
        return;
    }

    if (_onChatChangedToolSync) {
        return;
    }
    _onChatChangedToolSync = true;

    requestAnimationFrame(() => {
        _onChatChangedToolSync = false;
        toolRecursionDepth = 0;
        const revision = pathfinderChatSyncRevision;
        void (async () => {
            try {
                const pathfinderAgent = getPathfinderRuntimeAgent();
                if (pathfinderAgent) {
                    await syncPathfinderAgentLorebooksForCurrentChat(pathfinderAgent, { persist: true });
                }
            } catch (error) {
                console.warn('[Pawthfinder] Failed to save agent', error);
            } finally {
                if (revision === pathfinderChatSyncRevision) syncToolAgentRegistrations();
            }
        })();
    });
}

function invalidatePathfinderRetrieval() {
    pathfinderRetrievalCacheRevision++;
    pathfinderSwipeRetrievalMemory.clear();
    abortActivePathfinderRetrieval();
    clearPathfinderRetrievalToast();
    clearPathfinderExtensionPrompts();
}

/**
 * A card's name, tags or excluded entries decide which lore Pawthfinder may retrieve for it,
 * so a change drops cached and in-flight retrievals instead of reusing lore chosen before.
 */
function onPathfinderCardScopeChanged() {
    invalidatePathfinderRetrieval();
}

function onWorldInfoUpdatedToolSync(name, data, options) {
    if (typeof name === 'string' && name) {
        // Other queued tools remain valid when a sibling tool commits its save.
        if (options?.replaced || !isPathfinderSelfWrite(name)) pathfinderToolRevision++;
        onPathfinderWorldInfoUpdated(name, data, options);
        invalidatePathfinderRetrieval();
    }
    syncToolAgentRegistrations();
}

async function onWorldInfoRenamedOrDeleted(oldName, newName = '') {
    if (typeof oldName !== 'string' || !oldName) return;
    pathfinderToolRevision++;
    if (newName) onPathfinderWorldInfoRenamed(oldName, newName);
    else onPathfinderWorldInfoDeleted(oldName);
    invalidatePathfinderRetrieval();

    const retarget = settings => {
        if (!settings || !(settings.enabledLorebooks?.includes(oldName) || settings.selectedLorebook === oldName
            || Object.hasOwn(settings.bookPermissions ?? {}, oldName))) return null;
        const enabledLorebooks = [...new Set((settings.enabledLorebooks ?? []).map(name => name === oldName ? newName : name).filter(Boolean))];
        const bookPermissions = { ...(settings.bookPermissions ?? {}) };
        if (newName && Object.hasOwn(bookPermissions, oldName)) {
            bookPermissions[newName] ??= bookPermissions[oldName];
        }
        delete bookPermissions[oldName];
        return {
            ...settings,
            enabledLorebooks,
            selectedLorebook: settings.selectedLorebook === oldName ? (newName || enabledLorebooks[0] || '') : settings.selectedLorebook,
            bookPermissions,
        };
    };

    for (const agent of getAgents().filter(isPathfinderToolAgent)) {
        const saved = await saveAgent(agent.id, { update: current => {
            const settings = retarget(current?.settings);
            return settings ? { ...current, settings } : null;
        } });
        if (!saved) continue;
        syncToolAgentRegistrations();
        notifyAgentGenerationStateChanged();
    }
    syncToolAgentRegistrations();
}

export async function undoPromptTransform(messageIndex) {
    const message = chat[messageIndex];
    if (!message || message.is_user || message.is_system) {
        return false;
    }

    const history = getPromptTransformHistoryForMessage(message);

    if (history.length === 0) {
        return false;
    }

    const lastEntry = history[history.length - 1];
    invalidateMessageTarget(message);
    const redo = getAgentExtraValue(message, PROMPT_TRANSFORM_REDO_KEY) ?? [];
    setAgentExtraValue(message, PROMPT_TRANSFORM_REDO_KEY, [...redo, lastEntry].slice(-MAX_TRANSFORM_HISTORY));
    message.mes = lastEntry.beforeText;
    reconcileTrackerMetadata();
    if (!await syncPromptTransformMessageStateAsync(message, messageIndex)) return false;
    saveChatDebouncedForAgent();
    scheduleMessageRefresh(messageIndex, message);
    return true;
}

export async function redoPromptTransform(messageIndex) {
    const message = chat[messageIndex];
    if (!message || message.is_user || message.is_system) {
        return false;
    }

    const redo = getAgentExtraValue(message, PROMPT_TRANSFORM_REDO_KEY);
    const redoEntry = Array.isArray(redo) ? redo.at(-1) : null;

    if (!redoEntry || getTransformChainText(redoEntry.beforeText) !== getTransformChainText(message.mes)) {
        return false;
    }

    invalidateMessageTarget(message);
    setAgentExtraValue(message, PROMPT_TRANSFORM_REDO_KEY, redo.slice(0, -1));
    message.mes = redoEntry.afterText;
    reconcileTrackerMetadata();
    if (!await syncPromptTransformMessageStateAsync(message, messageIndex)) return false;
    saveChatDebouncedForAgent();
    scheduleMessageRefresh(messageIndex, message);
    return true;
}

/**
 * Registers all event listeners for the agent runner.
 */
async function persistPathfinderRuntimeSettingsToAgent() {
    const agent = getPathfinderRuntimeAgent();
    if (!agent) {
        return;
    }

    const { pipelinePrompts, pipelines } = structuredClone(getPathfinderRuntimeSettings());
    await saveAgent(agent.id, { update: current => current
        ? { ...current, settings: { ...current.settings, pipelinePrompts, pipelines } }
        : null });
}

export function initAgentRunner() {
    if (agentRunnerInitialized) {
        return;
    }

    agentRunnerInitialized = true;
    setAgentGenerationContextProvider(getAgentGenerationContext);
    setAgentWorkProbe(isAgentWorkPending);
    initPostGenerationRecoveryHooks();
    setPromptStorePersistHook(() => { void persistPathfinderRuntimeSettingsToAgent(); });
    installRoleplayPreviewPostGenProgress({
        isEnabled: () => Boolean(getGlobalSettings()?.promptTransformShowNotifications),
        isGroupChat: () => Boolean(getContext()?.groupId),
    });

    eventSource.on(event_types.GENERATION_STARTED, onGenerationStarted);
    if (event_types.GROUP_WRAPPER_STARTED) {
        eventSource.on(event_types.GROUP_WRAPPER_STARTED, onGroupWrapperStarted);
    }
    if (event_types.GROUP_WRAPPER_FINISHED) {
        eventSource.on(event_types.GROUP_WRAPPER_FINISHED, onGroupWrapperFinished);
    }
    onGroupTalkBurstEnded(() => { void runPendingGroupTurnCompanions(); });
    eventSource.on(event_types.GENERATION_AFTER_COMMANDS, onGenerationAfterCommands);
    eventSource.on(event_types.GENERATION_ENDED, onGenerationEnded);
    eventSource.on(event_types.GENERATION_STOPPED, onGenerationStopped);
    eventSource.on(event_types.MESSAGE_RECEIVED, onMessageReceived);
    eventSource.on(event_types.MESSAGE_EDITED, onMessageEdited);
    if (event_types.MESSAGE_DELETED) {
        eventSource.on(event_types.MESSAGE_DELETED, () => {
            if (reconcileTrackerMetadata()) saveChatDebouncedForAgent();
        });
    }

    if (event_types.STREAM_TOKEN_RECEIVED) {
        eventSource.on(event_types.STREAM_TOKEN_RECEIVED, onStreamTokenReceived);
    }

    if (event_types.CHARACTER_MESSAGE_RENDERED) {
        eventSource.on(event_types.CHARACTER_MESSAGE_RENDERED, onCharacterMessageRendered);
    }

    if (event_types.IMPERSONATE_READY) {
        eventSource.on(event_types.IMPERSONATE_READY, onImpersonateReady);
    }

    if (event_types.MESSAGE_SWIPED) {
        eventSource.on(event_types.MESSAGE_SWIPED, onMessageSwiped);
    }

    if (event_types.MESSAGE_SWIPE_DELETED) {
        eventSource.on(event_types.MESSAGE_SWIPE_DELETED, onMessageSwipeDeleted);
    }

    if (event_types.CHAT_COMPLETION_SETTINGS_READY) {
        eventSource.on(event_types.CHAT_COMPLETION_SETTINGS_READY, onChatCompletionSettingsReady);
    }

    if (event_types.GENERATE_AFTER_COMBINE_PROMPTS) {
        eventSource.on(event_types.GENERATE_AFTER_COMBINE_PROMPTS, onGenerateAfterCombinePrompts);
    }

    if (event_types.CHAT_COMPLETION_PROMPT_READY) {
        eventSource.on(event_types.CHAT_COMPLETION_PROMPT_READY, onChatCompletionPromptReady);
    }

    if (event_types.GENERATION_OUTPUT_BUFFERING_DECISION) {
        eventSource.on(event_types.GENERATION_OUTPUT_BUFFERING_DECISION, onGenerationOutputBufferingDecision);
    }

    if (event_types.MAIN_GENERATION_OUTPUT_READY) {
        eventSource.on(event_types.MAIN_GENERATION_OUTPUT_READY, onMainGenerationOutputReady);
    }

    if (event_types.WORLDINFO_ENTRIES_LOADED) {
        eventSource.on(event_types.WORLDINFO_ENTRIES_LOADED, onWorldInfoEntriesLoaded);
    }

    if (event_types.WORLD_INFO_ACTIVATED) {
        eventSource.on(event_types.WORLD_INFO_ACTIVATED, recordActiveLore);
        eventSource.on(event_types.WORLD_INFO_ACTIVATED, onWorldInfoActivated);
    }

    if (event_types.CHAT_CHANGED) {
        eventSource.on(event_types.CHAT_CHANGED, migrateLegacyRegexSnapshotsForCurrentChat);
        eventSource.on(event_types.CHAT_CHANGED, onChatChangedToolSync);
    }

    if (event_types.WORLDINFO_UPDATED) {
        eventSource.on(event_types.WORLDINFO_UPDATED, onWorldInfoUpdatedToolSync);
    }

    if (event_types.WORLDINFO_RENAMED) {
        eventSource.on(event_types.WORLDINFO_RENAMED, onWorldInfoRenamedOrDeleted);
    }
    if (event_types.CHARACTER_RENAMED) {
        eventSource.on(event_types.CHARACTER_RENAMED, onPathfinderCardScopeChanged);
    }
    globalThis.addEventListener?.('neconyan:card-exclusions-updated', onPathfinderCardScopeChanged);
    globalThis.addEventListener?.('neconyan:character-tags-changed', onPathfinderCardScopeChanged);
    if (event_types.WORLDINFO_DELETED) {
        eventSource.on(event_types.WORLDINFO_DELETED, name => onWorldInfoRenamedOrDeleted(name));
    }

    migrateLegacyRegexSnapshotsForCurrentChat();
}

/**
 * Runs a single inline agent's post passes (forced prompt pass, then agent regex)
 * on a plain text value that is not a chat message.
 * @param {object} agent
 * @param {string} text
 * @param {string} generationType Labeling context for the prompt pass
 * @param {{ characterOverride?: string, messageContext?: object, recentChatEndIndex?: number, runtimeAgents?: object[], cancelRevision?: number }} [options]
 * @returns {Promise<{ text: string, changed: boolean, promptRuns: object[] }>}
 */
export async function runSingleAgentPostPassesOnText(agent, text, generationType, { characterOverride = '', messageContext = {}, runtimeAgents = [], cancelRevision = agentGenerationCancelRevision, recentChatEndIndex = null } = {}) {
    let currentText = String(text ?? '');
    let changed = false;
    let promptRuns = [];

    if (String(agent?.prompt ?? '').trim()) {
        const promptResult = await runPromptTransformAgentsForText([agent], currentText, generationType, { messageContext, runtimeAgents, cancelRevision, recentChatEndIndex, executionMode: 'sequential' });
        promptRuns = promptResult.promptRuns ?? [];
        currentText = promptResult.text;
        changed = changed || promptResult.changed;
    }

    if (agentGenerationCancelRevision !== cancelRevision || !isAgentRuntimeAllowed(agent) || !runtimeAgents.every(isAgentRuntimeAllowed)) {
        return { text: String(text ?? ''), changed: false, promptRuns };
    }
    if (getAgentRegexScripts(agent).length > 0) {
        const regexText = applyAgentRegexScriptsToText([agent], currentText, { characterOverride });
        if (regexText !== currentText) {
            currentText = regexText;
            changed = true;
        }
    }

    return { text: currentText, changed, promptRuns };
}

async function executeManualComposerAgentRun(agent, cancelRevision, target) {
    if (isCompanionAgent(agent)) {
        toastr.warning('Companion agents attach notes to messages and cannot rewrite the composer text.');
        return null;
    }

    const textarea = document.querySelector('#send_textarea');
    if (!textarea) {
        toastr.error('Composer text box not found.');
        return null;
    }

    const initialText = normalizeContentText(textarea.value);
    if (!initialText.trim()) {
        toastr.warning('The composer text box is empty.');
        return null;
    }

    const result = await runSingleAgentPostPassesOnText(agent, initialText, IMPERSONATE_GENERATION_TYPE, {
        characterOverride: getUserMessageName(),
        cancelRevision,
    });

    if (agentGenerationCancelRevision !== cancelRevision || target.state.chatId !== getCurrentSnapshotChatId()
        || target.state.chatLoadRevision !== chatLoadRevision || document.querySelector('#send_textarea') !== textarea) {
        return null;
    }

    if (!result.changed) {
        toastr.info(t`"${agent.name}" made no changes to the composer text.`, 'In-Chat Agents');
        return result;
    }

    if (normalizeContentText(textarea.value) !== initialText) {
        toastr.warning('Skipped applying the agent because the composer text changed while it was running.', 'In-Chat Agents');
        return null;
    }

    applyManualTargetWrite(target, () => { textarea.value = result.text; });
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    return result;
}

function warnManualAgentTargetChanged(agent) {
    toastr.warning(`The text changed before "${agent.name}" started, so it was skipped.`);
    return null;
}

const SERVER_RUN_FAILURES = {
    'length-limited': 'The Agent reply was cut short, so the message was kept.',
    refused: 'The model refused the rewrite, so the message was kept.',
    error: 'Check the connection and try again.',
};

/**
 * Reads the result of a manual Agent run the server finished and saved.
 * @param {import('./agent-store.js').InChatAgent} agent
 * @param {number} messageIndex
 * @param {string} beforeText
 * @param {{ state: string, error?: string }} remote
 */
function readServerAgentRun(agent, messageIndex, beforeText, remote) {
    if (remote.state !== 'completed') {
        return { agentId: agent.id, agentName: agent.name, status: remote.state === 'cancelled' ? 'cancelled' : 'failed', error: remote.error, changed: false };
    }
    const message = chat[messageIndex];
    const runs = getAgentExtraValue(message, PROMPT_RUNS_EXTRA_KEY);
    const run = (isThinkingRecoveryAgent(agent) ? getAgentExtraValue(message, THINKING_RECOVERY_RUN_EXTRA_KEY)
        : (Array.isArray(runs) ? runs : []).findLast(item => item?.agentId === agent.id)) ?? {};
    const failure = SERVER_RUN_FAILURES[run.status] || (run.failed ? 'The reply could not be recovered, so the message was kept.' : '');
    return {
        ...run,
        agentId: agent.id,
        agentName: agent.name,
        status: failure ? 'failed' : run.status === 'stopped' ? 'cancelled' : 'done',
        error: failure ? run.error || failure : run.error,
        changed: message?.mes !== beforeText,
    };
}

async function runManualThinkingRecoveryFollowUp(message, messageIndex, generationType, recoveryResult, target, postProcessingTarget, cancelRevision) {
    if (target.state) target.state.mes = message.mes;
    if (cancelRevision !== agentGenerationCancelRevision || !target.isCurrent()) return;
    const activeAgents = getActiveAgentsForMessage(generationType, buildActivationSnapshot(generationType))
        .filter(item => !isThinkingRecoveryAgent(item));
    if (!activeAgents.length) return;
    const recoveredBaseline = message.mes;
    const isFollowUpCurrent = () => cancelRevision === agentGenerationCancelRevision && target.isCurrent();
    const companionStageArgs = { messageIndex, message, generationType, activeAgents: activeAgents.filter(isAgentRuntimeAllowed) };
    const runCompanions = Boolean(companionRuntime?.runCompanionStage);
    const concurrentCompanionStage = runCompanions && getGlobalSettings().companionConcurrentWithPostGen
        ? companionRuntime.runCompanionStage(companionStageArgs).catch(error => {
            console.warn('[InChatAgents] Companion stage failed:', error);
        })
        : null;
    try {
        let currentText = recoveredBaseline;
        let promptRuns = [];
        const promptTransformAgents = getPromptTransformAgentsForMessage(activeAgents, generationType);
        if (promptTransformAgents.length > 0 && isFollowUpCurrent()) {
            const promptStage = await runPromptTransformPasses(promptTransformAgents, message, generationType, currentText, messageIndex, {
                cancelRevision,
                stopOnBlocked: true,
                isCurrent: isFollowUpCurrent,
                progressToast: true,
            });
            promptRuns = promptStage.promptRuns ?? [];
            if (promptStage.staleTarget || !isFollowUpCurrent()) return;
            if (promptStage.changed) {
                currentText = promptStage.text;
            }
        }
        if (!isFollowUpCurrent()) return;
        for (const postAgent of activeAgents) {
            if (!isAgentRuntimeAllowed(postAgent)) continue;
            if (!['post', 'both'].includes(postAgent.phase) || !postAgent.postProcess?.enabled) continue;
            if (postAgent.postProcess.type === 'append' && postAgent.postProcess.appendText) {
                const appendedText = substituteParams(postAgent.postProcess.appendText);
                if (appendedText.trim()) {
                    currentText += appendedText;
                }
            }
        }
        if (typeof message.mes === 'string') {
            currentText = applyAgentRegexScriptsToText(activeAgents, currentText, { characterOverride: message.name, includeDisplay: false });
        }
        if (!isFollowUpCurrent()) return;
        const combinedChanged = typeof message.mes === 'string' && currentText !== recoveredBaseline;
        if (combinedChanged) {
            if (!applyManualTargetWrite(target, () => setPostProcessingText(message, currentText, postProcessingTarget))) return;
            recordAppliedTransformation(message, recoveredBaseline, promptRuns);
            if (!await syncPromptTransformMessageStateAsync(message, messageIndex)) return;
        }
        if (!isFollowUpCurrent()) return;
        updatePromptTransformRuns(message, [recoveryResult, ...promptRuns]);
        reconcileTrackerMetadata(activeAgents);
        updateMessageRegexSnapshot(message, activeAgents, generationType);
        syncAssistantMessageStateToSwipe(message, messageIndex);
        saveChatDebouncedForAgent({ deferBackup: false });
        scheduleMessageRefresh(messageIndex, message, { deferBackup: true });
        if (concurrentCompanionStage) {
            await concurrentCompanionStage;
        } else if (runCompanions && isFollowUpCurrent()) {
            try {
                await companionRuntime.runCompanionStage(companionStageArgs);
            } catch (error) {
                console.warn('[InChatAgents] Companion stage failed:', error);
            }
        }
        if (runCompanions && isFollowUpCurrent()) {
            await runTropeGuardRewriteStage({
                message,
                messageIndex,
                activeAgents,
                generationType,
                isCurrent: isFollowUpCurrent,
                cancelRevision,
                write: text => applyManualTargetWrite(target, () => setPostProcessingText(message, text, postProcessingTarget)),
            });
        }
    } finally {
        if (concurrentCompanionStage) await Promise.allSettled([concurrentCompanionStage]);
    }
}

async function executeManualAgentRun(agentId, target, cancelRevision = agentGenerationCancelRevision) {
    const runTarget = normalizeManualRunTarget(target);
    const agent = getAgentById(agentId);
    if (!agent) {
        toastr.error('Agent not found.');
        return null;
    }
    if (!isAgentRuntimeAllowed(agent) || agentGenerationCancelRevision !== cancelRevision) {
        return null;
    }
    if (!target.isCurrent()) return warnManualAgentTargetChanged(agent);

    if (runTarget.kind === 'composer') {
        if (target.state.chatId !== getCurrentSnapshotChatId() || target.state.chatLoadRevision !== chatLoadRevision
            || document.querySelector('#send_textarea') !== target.composer || target.composer?.value !== target.composerText) return warnManualAgentTargetChanged(agent);
        return await executeManualComposerAgentRun(agent, cancelRevision, target);
    }

    if (!isMessageTargetCurrent(target.message, target.state, runTarget.messageIndex, { text: false })) return warnManualAgentTargetChanged(agent);

    if (runTarget.kind === 'companion') {
        if (isCompanionAgent(agent)) {
            toastr.warning('Companion agents cannot post-process other companion notes.');
            return null;
        }

        if (!companionRuntime?.applyAgentPostPassesToCompanionResult) {
            toastr.error('Companions are not available right now. Reload the page and try again.');
            return null;
        }

        return await companionRuntime.applyAgentPostPassesToCompanionResult(agent.id, runTarget.messageIndex, runTarget.companionAgentId, {
            cancelRevision,
            applyWrite: write => applyManualTargetWrite(target, write),
        });
    }

    const messageIndex = runTarget.messageIndex;
    await commitOpenEditorForMessage(messageIndex);

    // A queued run whose Stop arrived while it waited must not send a request.
    if (!isAgentRuntimeAllowed(agent) || agentGenerationCancelRevision !== cancelRevision) {
        return null;
    }
    if (!isMessageTargetCurrent(target.message, target.state, messageIndex, { text: false, revision: false })) return warnManualAgentTargetChanged(agent);
    const message = chat[messageIndex];
    if (!message || message.is_user || message.is_system) {
        return null;
    }

    if (isCompanionAgent(agent)) {
        if (!companionRuntime?.runCompanionAgentOnMessage) {
            toastr.error('Companions are not available right now. Reload the page and try again.');
            return null;
        }

        return await companionRuntime.runCompanionAgentOnMessage(agent.id, messageIndex, { cancelRevision });
    }

    const beforeServerText = message.mes;
    const remote = await runAgentActionOnServer({ mode: 'run', agentIds: [agent.id], messageIndex });
    if (remote) {
        if (!remote.current) return null;
        const serverResult = readServerAgentRun(agent, messageIndex, beforeServerText, remote);
        if (shouldShowPromptTransformNotifications(agent)) {
            if (serverResult.status === 'done') {
                showPromptTransformResultToast(agent, { status: serverResult.changed ? 'changed' : 'unchanged' });
            } else if (serverResult.status === 'failed') {
                showPromptTransformResultToast(agent, { status: 'error', error: serverResult.error });
            }
        }
        return serverResult;
    }

    const generationType = 'normal';
    const beforeText = message.mes;
    const messageTarget = captureMessageTargetState(message);
    const postProcessingTarget = getAgentPostProcessingTarget(message);
    const recoveryInput = isThinkingRecoveryAgent(agent) ? thinkingRecoveryInput(message, chat[messageIndex + 1]) : null;
    const regexSnapshotChanged = !recoveryInput && refreshRegexSnapshotForAgentOnMessage(agent.id, messageIndex, {
        generationType,
        includeForcedAgent: true,
        markPendingSave: false,
        respectGenerationTypes: false,
        save: false,
    });
    const recovery = recoveryInput?.eligible ? await runThinkingRecoveryAgent(agent, message,
        recoveryInput.continuation ? 'continue' : generationType, recoveryInput.reasoning, messageIndex, {
            cancelRevision, isCurrent: () => target.isCurrent() && isMessageTargetCurrent(message, messageTarget, messageIndex),
            continuation: recoveryInput.continuation, prefix: recoveryInput.prefix,
            toolResults: formatToolResults(precedingToolInvocations(chat, messageIndex)),
        }) : null;
    if (recoveryInput && !recoveryInput.eligible && shouldShowPromptTransformNotifications(agent)) {
        toastr.info('This message already has a reply or has no completed thinking to recover.', escapeToastHtml(agent.name), { timeOut: 5000 });
    }
    const result = recoveryInput ? { ...recovery, agentId: agent.id, agentName: agent.name,
        status: recovery?.status ?? 'skipped-not-eligible',
        nextMessageText: recovery?.text ? recoveryInput.prefix + recovery.text : beforeText,
        changed: Boolean(recovery?.text),
    } : await runPromptTransformAgent(agent, message, generationType, null, messageIndex, {
        applyToMessage: false,
        cancelRevision,
    });
    if (result.status === 'stale-target') {
        toastr.warning('The message changed while the agent was running, so its result was discarded.');
        return null;
    }
    if (result.status === 'cancelled' || agentGenerationCancelRevision !== cancelRevision || !isMessageTargetCurrent(message, messageTarget, messageIndex)) {
        return null;
    }

    if (!recoveryInput && !['truncated', 'refused'].includes(result.status)) {
        result.nextMessageText = applyAgentRegexScriptsToText([agent], result.nextMessageText, { characterOverride: message.name, includeDisplay: false });
        result.changed = result.nextMessageText !== beforeText;
    }
    if (recovery) {
        const run = { ...recovery, failed: !recovery.text, reasoning: recoveryInput.reasoning, continuation: recoveryInput.continuation };
        delete run.text;
        setAgentExtraValue(message, THINKING_RECOVERY_RUN_EXTRA_KEY, run);
    }
    if (result.changed) {
        // Companions share accepted agent rewrites, but still reject edits and swipe changes.
        if (!applyManualTargetWrite(target, () => setPostProcessingText(message, result.nextMessageText, postProcessingTarget))) return null;
        if (recoveryInput) {
            if (message.extra.generation_outcome?.reason === 'reasoning_only') deleteAgentExtraValue(message, 'generation_outcome');
            setContinuationEmptyMarker(message.extra, false);
        }
        recordAppliedTransformation(message, beforeText, [result]);
        reconcileTrackerMetadata();
        if (!await syncPromptTransformMessageStateAsync(message, messageIndex)) return null;
    }

    const promptTransformRunsChanged = updatePromptTransformRuns(message, [result]);
    if (regexSnapshotChanged || promptTransformRunsChanged) {
        saveChatDebouncedForAgent();
    }

    const historyChanged = result.changed;
    if (historyChanged) {
        syncAssistantMessageStateToSwipe(message, messageIndex);
        saveChatDebouncedForAgent();
    }

    if (result.changed || regexSnapshotChanged) {
        scheduleMessageRefresh(messageIndex, message);
    }

    if (recoveryInput && result.changed) {
        await runManualThinkingRecoveryFollowUp(
            message,
            messageIndex,
            recoveryInput.continuation ? 'continue' : generationType,
            result,
            target,
            postProcessingTarget,
            cancelRevision,
        );
    }

    return result;
}

/**
 * Manually runs a single agent on a specific message (on-demand, not triggered by generation).
 * Requests are queued so repeated manual runs apply one at a time.
 * @param {string} agentId
 * @param {number} messageIndex
 * @returns {Promise<import('./agent-store.js').InChatAgent | null>}
 */
export async function runAgentOnMessage(agentId, messageIndex) {
    return await runAgentOnTarget(agentId, { kind: 'message', messageIndex: Number(messageIndex) });
}

/**
 * Manually runs a single agent on a chosen target: a chat message, the composer
 * text box, or a companion result on a message. Queued like other manual runs.
 * @param {string} agentId
 * @param {number|{ kind: 'message'|'composer'|'companion', messageIndex?: number, companionAgentId?: string }} target
 */
export async function runAgentOnTarget(agentId, target) {
    if (!areAgentsGloballyEnabled()) {
        toastr.warning('In-Chat Agents are disabled.');
        return null;
    }

    return await enqueueManualAgentRun(agentId, target);
}

function inspectTrackerRepairState(agent, text, characterOverride) {
    return withReadOnlyVariables(() => inspectTrackerRepairStateWithScripts(agent, text, {
        scripts: getAgentRegexScripts(agent), characterOverride,
        substituteParamsFn: substituteParams, substituteParamsExtendedFn: substituteParamsExtended,
    }));
}

export async function runTrackerFixOnMessage(messageIndex, { cancelRevision = agentGenerationCancelRevision } = {}) {
    if (!areAgentsGloballyEnabled()) {
        toastr.warning('In-Chat Agents are disabled.');
        return null;
    }

    const message = chat[messageIndex];
    if (!message || message.is_user || message.is_system) {
        return null;
    }
    const target = { kind: 'message', messageIndex, message, state: captureMessageTargetState(message), isCurrent: () => true };
    return await enqueueManualOperation(manualAgentRunQueues[0], target, () => executeTrackerFixOnMessage(target, cancelRevision), cancelRevision);
}

function reportServerTrackerFix(messageIndex, remote) {
    if (remote.state !== 'completed') {
        console.warn('[InChatAgents] Tracker repair did not finish on the server.', remote.error || remote.state);
        toastr.warning(remote.error ? localizeMessage(remote.error) : t`1 error. Some trackers could not be repaired. Check the connection the agent uses, then try again.`, 'Tracker repair incomplete');
        return;
    }
    const runs = getAgentExtraValue(chat[messageIndex], PROMPT_RUNS_EXTRA_KEY);
    const promptRuns = Array.isArray(runs) ? runs : [];
    const trackerRepairs = promptRuns.filter(run => run?.mode === 'tracker-repair' && run.changed).length;
    const changedRuns = promptRuns.filter(run => run?.mode !== 'tracker-repair' && run?.changed).length;
    const errorRuns = promptRuns.filter(run => run?.status === 'error').length;
    const parts = [];
    if (trackerRepairs > 0) parts.push(trackerRepairs > 1 ? t`${trackerRepairs} trackers repaired` : t`1 tracker repaired`);
    if (changedRuns > 0) parts.push(changedRuns > 1 ? t`${changedRuns} prompt transforms applied` : t`1 prompt transform applied`);
    if (errorRuns > 0) {
        console.warn('[InChatAgents] Tracker repair failed for some Agents on the server.', promptRuns.filter(run => run?.status === 'error'));
        parts.push(errorRuns > 1
            ? t`${errorRuns} errors. Some trackers could not be repaired. Check the connection the agent uses, then try again.`
            : t`1 error. Some trackers could not be repaired. Check the connection the agent uses, then try again.`);
        toastr.warning(parts.join(', '), 'Tracker repair incomplete');
    } else if (parts.length > 0) {
        toastr.success(parts.join(', '), 'Trackers fixed');
    } else {
        toastr.info('No tracker changes were needed.', 'Trackers checked');
    }
}

async function executeTrackerFixOnMessage(submittedTarget, cancelRevision) {
    const { message, messageIndex } = submittedTarget;
    if (!areAgentsGloballyEnabled() || agentGenerationCancelRevision !== cancelRevision
        || !isMessageTargetCurrent(message, submittedTarget.state, messageIndex, { text: false })) return null;
    resetChatBackupSequence();
    await commitOpenEditorForMessage(messageIndex);
    if (!isMessageTargetCurrent(message, submittedTarget.state, messageIndex, { text: false, revision: false })) return null;

    const generationType = 'normal';
    const beforeText = message.mes;
    const target = captureMessageTargetState(message);
    const fixCancelRevision = cancelRevision;
    const isFixCancelled = () => agentGenerationCancelRevision !== fixCancelRevision;
    const isFixTargetCurrent = () => !isFixCancelled() && isMessageTargetCurrent(message, target, messageIndex);
    if (!isFixTargetCurrent()) return null;
    const enabledAgents = getEnabledAgents();
    const trackerAgents = enabledAgents.filter(agent => !isCompanionAgent(agent) && isTrackerFixAgent(agent));

    if (trackerAgents.length === 0) {
        toastr.info('No enabled tracker agents found.');
        return null;
    }

    const remote = await runAgentActionOnServer({ mode: 'repair-trackers', agentIds: trackerAgents.map(agent => agent.id), messageIndex });
    if (remote) {
        if (remote.current) reportServerTrackerFix(messageIndex, remote);
        return null;
    }

    const trackerExtractAgents = trackerAgents.filter(agent =>
        agent.postProcess?.enabled &&
        agent.postProcess.type === 'extract' &&
        agent.postProcess.extractVariable,
    );
    const trackerTransformAgents = trackerAgents.filter(agent =>
        !trackerExtractAgents.includes(agent) &&
        (agent.phase === 'post' || agent.phase === 'both') &&
        agent.postProcess?.promptTransformEnabled &&
        String(agent.prompt ?? '').trim(),
    );

    let regexSnapshotChanged = false;
    for (const agent of trackerAgents) {
        const changed = refreshRegexSnapshotForAgentOnMessage(agent.id, messageIndex, {
            generationType,
            includeForcedAgent: true,
            markPendingSave: false,
            respectGenerationTypes: false,
            save: false,
        });
        regexSnapshotChanged = regexSnapshotChanged || changed;
    }

    let chatStateChanged = false;
    let messageDisplayChanged = false;
    const promptRuns = [];
    let trackerRepairs = 0;
    let trackerRepairErrors = 0;
    let unsafeTrackerRepairs = 0;
    let currentPromptTransformText = unwrapAssistantResponseWrapper(message.mes);

    const promptTransformResult = await runPromptTransformPasses(trackerTransformAgents.map(markTrackerRepairRunAgent), message, generationType, currentPromptTransformText, messageIndex, {
        cancelRevision: fixCancelRevision,
        isCurrent: isFixTargetCurrent,
        executionMode: 'sequential',
    });
    if (!isFixTargetCurrent() || promptTransformResult.staleTarget) return null;
    promptRuns.push(...promptTransformResult.promptRuns);
    if (promptTransformResult.changed) {
        currentPromptTransformText = promptTransformResult.text;
        chatStateChanged = true;
        messageDisplayChanged = true;
    }

    // Neconyan divergence: Fix Trackers repairs the raw tracker block and then
    // derives metadata from that validated text instead of discarding model output.
    for (const agent of trackerExtractAgents) {
        if (!isFixTargetCurrent()) return null;
        if (!isAgentRuntimeAllowed(agent)) continue;

        const inspection = inspectTrackerRepairState(agent, currentPromptTransformText, message.name);
        if (inspection.status === 'valid') {
            continue;
        }

        const reordered = repairTrackerFieldOrder(agent, currentPromptTransformText);
        if (reordered !== currentPromptTransformText && inspectTrackerRepairState(agent, reordered, message.name).status === 'valid') {
            currentPromptTransformText = reordered;
            chatStateChanged = true;
            messageDisplayChanged = true;
            trackerRepairs++;
            continue;
        }

        if (inspection.blocks.some(block => !block.replaceable)) {
            trackerRepairErrors++;
            unsafeTrackerRepairs++;
            continue;
        }

        if (!String(agent.prompt ?? '').trim()) {
            trackerRepairErrors++;
            continue;
        }

        try {
            const repairAgent = {
                ...markTrackerRepairRunAgent(agent),
                prompt: `${String(agent.prompt).trim()}\n\n${TRACKER_REPAIR_INSTRUCTION}\nRepair the existing tracker records in the selected reply. Preserve their facts and return every record for this tracker in the exact required format, with all header separators, fields and closing tags. Return the repaired records even when nothing changed in the scene.`,
                postProcess: {
                    ...agent.postProcess,
                    promptTransformMode: 'append',
                },
            };
            const result = await runPromptTransformAgent(repairAgent, message, generationType, currentPromptTransformText, messageIndex, {
                applyToMessage: false,
                cancelRevision: fixCancelRevision,
                acceptOutput: text => {
                    const repaired = inspectTrackerRepairState(agent, unwrapAssistantResponseWrapper(text).trim(), message.name);
                    return repaired.status === 'valid' && repaired.payloads.length >= inspection.blocks.length;
                },
            });
            if (!isFixTargetCurrent() || result.status === 'stale-target') return null;
            const repaired = inspectTrackerRepairState(agent, result.outputText, message.name);
            if (!String(result.outputText ?? '').trim() || ['error', 'cancelled', 'truncated'].includes(result.status)
                || repaired.status !== 'valid' || repaired.payloads.length < inspection.blocks.length) {
                trackerRepairErrors++;
                continue;
            }

            const merged = mergeTrackerRepairPayload(agent, currentPromptTransformText, result.outputText, {
                prepend: shouldPrependPromptTransformOutput(agent, result.outputText),
            });
            if (!merged.changed) {
                trackerRepairErrors++;
                continue;
            }

            currentPromptTransformText = merged.text;
            chatStateChanged = true;
            messageDisplayChanged = true;
            trackerRepairs++;
        } catch (error) {
            trackerRepairErrors++;
            console.warn(`[InChatAgents] Tracker repair failed in agent "${agent.name}":`, error);
        }
    }

    if (!isFixTargetCurrent()) {
        return null;
    }

    const utilityAgents = trackerAgents.filter(agent =>
        isAgentRuntimeAllowed(agent) &&
        agent.postProcess?.enabled &&
        agent.postProcess.type !== 'regex' &&
        agent.postProcess.type !== 'extract',
    );

    for (const agent of utilityAgents) {
        const postProcess = agent.postProcess;

        switch (postProcess.type) {
            case 'append': {
                if (!postProcess.appendText) {
                    break;
                }

                const appendedText = substituteParams(postProcess.appendText);
                if (appendedText.trim()) {
                    currentPromptTransformText += appendedText;
                    chatStateChanged = true;
                    messageDisplayChanged = true;
                }
                break;
            }
        }
    }

    currentPromptTransformText = applyAgentRegexScriptsToText(trackerAgents, currentPromptTransformText, {
        characterOverride: message.name, includeDisplay: false,
    });
    if (!isFixTargetCurrent()) return null;
    const textChanged = currentPromptTransformText !== message.mes;
    if (!applyManualTargetWrite(submittedTarget, () => setPostProcessingText(message, currentPromptTransformText, getAgentPostProcessingTarget(message)))) return null;
    target.mes = currentPromptTransformText;
    const trackerMetadataUpdates = reconcileTrackerMetadata(trackerExtractAgents);
    if (trackerMetadataUpdates) chatStateChanged = true;
    if (promptRuns.length > 0 && updatePromptTransformRuns(message, promptRuns)) {
        chatStateChanged = true;
    }

    if (recordAppliedTransformation(message, beforeText, promptRuns, 'Tracker repair')) {
        chatStateChanged = true;
        messageDisplayChanged = true;
    }

    if (textChanged) {
        chatStateChanged = true;
        messageDisplayChanged = true;
        if (!await syncPromptTransformMessageStateAsync(message, messageIndex)) return null;
    }
    if (!isFixTargetCurrent()) {
        return null;
    }

    if (chatStateChanged || regexSnapshotChanged) {
        syncAssistantMessageStateToSwipe(message, messageIndex);
        saveChatDebouncedForAgent({ deferBackup: false });
    }

    if (messageDisplayChanged || regexSnapshotChanged) {
        scheduleMessageRefresh(messageIndex, message, { deferBackup: true });
    }

    const changedRuns = promptRuns.filter(r => r.changed);
    const failedRuns = promptRuns.filter(r => r.status === 'error');
    const postProcessRuns = utilityAgents.length + trackerMetadataUpdates;
    const errorRuns = failedRuns.length + trackerRepairErrors;
    // Each part is a whole phrase for the translator, with its own singular and plural; the error count and its advice
    // are one text, so no key ever has to match the joined summary.
    const parts = [];
    if (trackerRepairs > 0) parts.push(trackerRepairs > 1 ? t`${trackerRepairs} trackers repaired` : t`1 tracker repaired`);
    if (changedRuns.length > 0) parts.push(changedRuns.length > 1 ? t`${changedRuns.length} prompt transforms applied` : t`1 prompt transform applied`);
    if (postProcessRuns > 0) parts.push(postProcessRuns > 1 ? t`${postProcessRuns} post-processes run` : t`1 post-process run`);
    if (regexSnapshotChanged) parts.push(t`regex snapshot updated`);

    if (errorRuns > 0) {
        console.warn('[InChatAgents] Tracker repair finished with errors.', { failedRuns, trackerRepairErrors, unsafeTrackerRepairs });
        let errors;
        if (unsafeTrackerRepairs > 0) {
            errors = errorRuns > 1
                ? t`${errorRuns} errors. A broken tracker has no clear start or end. Check that it has both a start marker and an end marker in the message, then try again.`
                : t`1 error. A broken tracker has no clear start or end. Check that it has both a start marker and an end marker in the message, then try again.`;
        } else {
            errors = errorRuns > 1
                ? t`${errorRuns} errors. Some trackers could not be repaired. Check the connection the agent uses, then try again.`
                : t`1 error. Some trackers could not be repaired. Check the connection the agent uses, then try again.`;
        }
        toastr.warning([...parts, errors].join(', '), 'Tracker repair incomplete');
    } else if (parts.length > 0) {
        toastr.success(parts.join(', '), 'Trackers fixed');
    } else {
        toastr.info('No tracker changes were needed.', 'Trackers checked');
    }
    return null;
}

// An eligible agent that did not deliver a usable answer must leave the whole
// rerun unapplied. Unchanged rewrites and empty append blocks are valid no-ops.
const RERUN_AGENT_FAILURE_STATUSES = new Set([
    'cancelled',
    'empty-response',
    'error',
    'refused',
    'skipped-runtime-filter',
    'stale-target',
    'truncated',
]);
// Rerun-only: stop before later sequential agents or synthesis once an answer
// is known to be unusable. Other callers keep the historical error-only stop.
const RERUN_AGENT_STOP_STATUSES = new Set([
    'empty-response',
    'refused',
    'skipped-runtime-filter',
    'truncated',
]);
const RERUN_SKIPPED_TITLE = 'Rerun agents skipped';

function getRerunProvenance(message) {
    const value = getAgentExtraValue(message, PROMPT_TRANSFORM_RERUN_PROVENANCE_KEY);
    if (!value || typeof value !== 'object') {
        return null;
    }

    return {
        baselineText: typeof value.baselineText === 'string' ? value.baselineText : '',
        resultText: typeof value.resultText === 'string' ? value.resultText : '',
        generatedBlocks: Array.isArray(value.generatedBlocks)
            ? value.generatedBlocks.filter(block => typeof block === 'string' && block.trim())
            : [],
    };
}

function setRerunProvenance(message, { baselineText, resultText, generatedBlocks }) {
    setAgentExtraValue(message, PROMPT_TRANSFORM_RERUN_PROVENANCE_KEY, {
        baselineText: String(baselineText ?? ''),
        resultText: String(resultText ?? ''),
        generatedBlocks: (Array.isArray(generatedBlocks) ? generatedBlocks : [])
            .map(block => String(block ?? '').trim())
            .filter(Boolean)
            .slice(-20),
    });
}

function addGeneratedAppendSuffix(beforeText, afterText, add) {
    if (typeof beforeText !== 'string' || typeof afterText !== 'string') {
        return;
    }

    // Stored history is already pre-colour. Keep the data raw so intentional
    // HTML and escaped characters survive the round trip.
    const before = beforeText.trim();
    const after = afterText.trim();
    if (!before || !after || after.length <= before.length) return;

    const appended = after.startsWith(before) ? after.slice(before.length) : '';
    const prepended = !appended && after.endsWith(before) ? after.slice(0, after.length - before.length) : '';
    const added = (appended || prepended).trim();
    // An append that echoed the whole body added no new block.
    if (!added || added === before) return;
    add(added);
}

// Blocks are only stripped when their exact text was produced by an append run,
// by this rerun before, or by a static utility append. A user edit inside a block
// leaves it unmatched, so authored text is never guessed away.
function collectRerunGeneratedAppendBlocks(message) {
    const blocks = new Set();
    const add = (value, { knownAppend = false } = {}) => {
        const block = String(value ?? '').trim();
        if (!block) return;
        if (knownAppend && block.length < 8) return;
        blocks.add(block);
    };

    for (const entry of getPromptTransformHistoryForMessage(message)) {
        if (entry.mode === 'append') addGeneratedAppendSuffix(entry.beforeText, entry.afterText, add);
    }

    const storedRuns = getAgentExtraValue(message, PROMPT_RUNS_EXTRA_KEY);
    if (Array.isArray(storedRuns)) {
        for (const run of storedRuns) {
            if (run?.mode === 'append') addGeneratedAppendSuffix(run.beforeText, run.nextMessageText, add);
        }
    }

    for (const block of getRerunProvenance(message)?.generatedBlocks ?? []) add(block);

    // A configured append is only a safe fallback when it is plain literal text.
    // Never evaluate macros here: some of them change variables as a side effect.
    for (const agent of getEnabledAgents()) {
        if (isCompanionAgent(agent) || !agent?.postProcess?.enabled || agent.postProcess.type !== 'append') continue;
        const appendText = String(agent.postProcess.appendText ?? '');
        if (!appendText || appendText.includes('{{') || appendText.includes('<%')) continue;
        add(appendText, { knownAppend: true });
    }

    return [...blocks];
}

function stripGeneratedAppendBlocks(text, blocks) {
    const originalText = String(text ?? '');
    let output = originalText;
    let removed = false;

    for (const block of blocks) {
        const trimmed = String(block ?? '').trim();
        if (!trimmed) continue;

        // Match the block only as a standalone passage, never as a fragment
        // inside an edited sentence.
        const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const pattern = new RegExp(`(^|(?:\\r?\\n){1,2})[ \\t]*${escaped}[ \\t]*(?=(?:\\r?\\n){1,2}|$)`, 'g');
        const next = output.replace(pattern, '$1');
        if (next === output) continue;
        output = next;
        removed = true;
    }

    if (!removed) return originalText;
    return output.replace(/(?:\r?\n){3,}/g, '\n\n').trim();
}

function isRerunProvenanceLinkedToCurrentReply(message, history, provenance) {
    const resultText = getTransformChainText(provenance?.resultText);
    if (!resultText) return false;
    if (resultText === getTransformChainText(message?.mes)) return true;
    return history.some(entry =>
        getTransformChainText(entry?.afterText) === resultText
        || getTransformChainText(entry?.beforeText) === resultText);
}

// Start from the text before earlier generated work, but keep both user edits
// and an explicit repair (Fix trackers) as fixed points. A rerun may remove
// generated add-ons from that fixed point, but never edits inside them.
function getRerunPostGenerationBaselineText(message) {
    const history = getPromptTransformHistoryForMessage(message);
    const provenance = getRerunProvenance(message);
    let source = message.mes;

    if (history.length > 0) {
        const boundaryEntry = [...history].reverse().find(entry =>
            entry?.mode === 'edit' || entry?.mode === 'continue' || !entry?.mode || entry?.agentName === 'Tracker repair');
        if (boundaryEntry && typeof boundaryEntry.afterText === 'string') {
            source = boundaryEntry.afterText;
        } else if (provenance?.baselineText && isRerunProvenanceLinkedToCurrentReply(message, history, provenance)) {
            // The capped history eventually forgets the original first beforeText.
            source = provenance.baselineText;
        } else if (typeof history[0]?.beforeText === 'string') {
            source = history[0].beforeText;
        }
    }

    return stripGeneratedAppendBlocks(source, collectRerunGeneratedAppendBlocks(message));
}

function collectRerunAppliedAppendBlocks(promptRuns, utilityBlocks = [], { baselineText = '', finalText = '' } = {}) {
    const blocks = new Set();
    const add = value => {
        const block = String(value ?? '').trim();
        if (block) blocks.add(block);
    };

    for (const run of promptRuns) {
        if (run?.mode === 'append') addGeneratedAppendSuffix(run.beforeText, run.nextMessageText, add);
    }
    for (const block of utilityBlocks) add(block);
    const baseline = getTransformChainText(baselineText);
    const result = getTransformChainText(finalText);
    return [...blocks]
        .filter(block => {
            const canonicalBlock = getTransformChainText(block);
            return canonicalBlock && canonicalBlock !== baseline && (!result || result.includes(canonicalBlock));
        })
        .slice(-20);
}

function isPostProcessingInFlightForMessage(message, messageIndex) {
    const swipeId = Number(message?.swipe_id);
    return postProcessingInFlightKeys.has(`${Number(messageIndex)}:${Number.isInteger(swipeId) ? swipeId : 0}`);
}

function warnRerunSkipped(stage) {
    toastr.warning(stage === 'before'
        ? 'The message changed before Rerun agents started, so it was skipped.'
        : 'The message changed while Rerun agents was running, so its result was discarded.', RERUN_SKIPPED_TITLE);
}

function warnRerunAlreadyProcessing() {
    toastr.info('Agents are already processing this reply. Wait for them to finish, then rerun agents.', 'Rerun agents unavailable');
}

function warnRerunIncomplete() {
    toastr.warning('Agents did not finish, so the reply was left unchanged. Check the connection the agents use, then try again.', 'Rerun agents incomplete');
}

function getRerunUtilityAgents(enabledAgents) {
    return enabledAgents.filter(agent =>
        !isCompanionAgent(agent) &&
        isAgentRuntimeAllowed(agent) &&
        agent.postProcess?.enabled &&
        agent.postProcess.type !== 'regex' &&
        (
            agent.phase === 'post' ||
            agent.phase === 'both' ||
            agent.postProcess.type === 'extract'
        ),
    );
}

/**
 * Reruns every enabled after-reply prompt agent on one assistant reply.
 * The run follows the After-reply agents setting: Run together starts every
 * request on the same reply, while Run one at a time feeds each result to the
 * next agent. It is queued as one manual batch, so individual manual runs stay
 * serial around it.
 *
 * @param {number} messageIndex
 * @param {{ cancelRevision?: number, isCurrent?: () => boolean }} [options]
 * @returns {Promise<null>}
 */
export async function rerunPostGenerationAgentsOnMessage(messageIndex, { cancelRevision = agentGenerationCancelRevision, isCurrent = () => true } = {}) {
    if (!areAgentsGloballyEnabled()) {
        toastr.warning('In-Chat Agents are disabled.');
        return null;
    }

    const numericMessageIndex = Number(messageIndex);
    const message = chat[numericMessageIndex];
    if (!Number.isInteger(numericMessageIndex) || !message || message.is_user || message.is_system) {
        return null;
    }
    if (isMainGenerationStillActive()) {
        toastr.info('The reply is still being generated. Wait for it to finish, then rerun agents.');
        return null;
    }
    if (isPostProcessingInFlightForMessage(message, numericMessageIndex)) {
        warnRerunAlreadyProcessing();
        return null;
    }
    if (getPromptTransformAgents(getEnabledAgents().filter(isAgentRuntimeAllowed)).length === 0) {
        toastr.info('No enabled after-reply prompt agents found.');
        return null;
    }

    const target = { kind: 'message', messageIndex: numericMessageIndex, message, state: captureMessageTargetState(message, numericMessageIndex), isCurrent };
    return await enqueueManualOperation(manualAgentRunQueues[0], target, () => executeRerunPostGenerationAgentsOnMessage(target, cancelRevision), cancelRevision);
}

/**
 * Whether rerunning a saved reply's Agents would run anything: after-reply
 * prompt Agents or automatic Companions.
 * @param {number} messageIndex
 * @returns {Promise<boolean>}
 */
export async function hasSavedReplyAgentWork(messageIndex) {
    const message = chat[messageIndex];
    if (!message || message.is_user || message.is_system || !areAgentsGloballyEnabled()) return false;
    if (getPromptTransformAgents(getEnabledAgents().filter(isAgentRuntimeAllowed)).length > 0) return true;
    const { getAutomaticCompanionAgents } = await import('./companion/companion-runner.js');
    return getAutomaticCompanionAgents(messageIndex).length > 0;
}

/**
 * Rerun the saved reply's after-reply Agents and its enabled automatic Companions, together when
 * Companions are set to run at the same time as after-reply Agents, otherwise one after the other.
 */
export async function rerunSavedReplyAgentsOnMessage(messageIndex, { isCurrent = () => true } = {}) {
    const message = chat[messageIndex];
    if (!message || message.is_user || message.is_system) return;
    if (!areAgentsGloballyEnabled()) {
        toastr.warning('In-Chat Agents are disabled.');
        return;
    }
    if (isPostProcessingInFlightForMessage(message, messageIndex)) {
        warnRerunAlreadyProcessing();
        return;
    }
    const target = { kind: 'message', messageIndex, message, state: captureMessageTargetState(message, messageIndex), isCurrent };
    const cancelRevision = agentGenerationCancelRevision;
    const canContinue = () => isCurrent() && areAgentsGloballyEnabled() && !isMainGenerationStillActive()
        && agentGenerationCancelRevision === cancelRevision
        && isMessageTargetCurrent(message, target.state, messageIndex, { text: false });
    const { runAutomaticCompanionsOnMessage } = await import('./companion/companion-runner.js');
    if (!canContinue() || !isMessageTargetCurrent(message, target.state, messageIndex)) return;
    if (getPromptTransformAgents(getEnabledAgents().filter(isAgentRuntimeAllowed)).length === 0) {
        await runAutomaticCompanionsOnMessage(messageIndex);
        return;
    }
    const rerunPostGenerationAgents = () => enqueueManualOperation(manualAgentRunQueues[0], target, () => executeRerunPostGenerationAgentsOnMessage(target, cancelRevision), cancelRevision);
    if (!getGlobalSettings().companionConcurrentWithPostGen) {
        await rerunPostGenerationAgents();
        if (canContinue()) await runAutomaticCompanionsOnMessage(messageIndex);
        return;
    }
    // Companions read the reply as it stands, so an open edit is saved before both start.
    await commitOpenEditorForMessage(messageIndex);
    if (!isMessageTargetCurrent(message, target.state, messageIndex, { text: false, revision: false })) return;
    target.state = captureMessageTargetState(message, messageIndex);
    if (!canContinue()) return;
    const companions = runAutomaticCompanionsOnMessage(messageIndex).catch(error => {
        console.warn('[InChatAgents] Companion stage failed:', error);
    });
    await Promise.allSettled([rerunPostGenerationAgents(), companions]);
}

async function executeRerunPostGenerationAgentsOnMessage(submittedTarget, cancelRevision) {
    const { message, messageIndex } = submittedTarget;
    if (!areAgentsGloballyEnabled() || !submittedTarget.isCurrent()) {
        return null;
    }
    if (!isMessageTargetCurrent(message, submittedTarget.state, messageIndex, { text: false })) {
        warnRerunSkipped('before');
        return null;
    }
    if (agentGenerationCancelRevision !== cancelRevision) return null;
    if (isMainGenerationStillActive()) {
        toastr.info('The reply is still being generated. Wait for it to finish, then rerun agents.');
        return null;
    }
    if (isPostProcessingInFlightForMessage(message, messageIndex)) {
        warnRerunAlreadyProcessing();
        return null;
    }

    resetChatBackupSequence();
    await commitOpenEditorForMessage(messageIndex);
    if (!message || message.is_user || message.is_system || !areAgentsGloballyEnabled() || !submittedTarget.isCurrent()) return null;
    if (!isMessageTargetCurrent(message, submittedTarget.state, messageIndex, { text: false, revision: false })) {
        warnRerunSkipped('before');
        return null;
    }
    if (agentGenerationCancelRevision !== cancelRevision) return null;
    if (isMainGenerationStillActive()) {
        toastr.info('The reply is still being generated. Wait for it to finish, then rerun agents.');
        return null;
    }
    if (isPostProcessingInFlightForMessage(message, messageIndex)) {
        warnRerunAlreadyProcessing();
        return null;
    }

    const enabledAgents = getEnabledAgents().filter(isAgentRuntimeAllowed);
    const promptTransformAgents = getPromptTransformAgents(enabledAgents);
    if (promptTransformAgents.length === 0) {
        toastr.info('No enabled after-reply prompt agents found.');
        return null;
    }

    const preRerunText = message.mes;
    const baselineText = getRerunPostGenerationBaselineText(message);
    const target = captureMessageTargetState(message);
    // Accept only the editor commit made above. The saved-reply batch shares
    // this target so Companions continue after that commit, but not a later edit.
    submittedTarget.state = target;
    const isRerunCancelled = () => agentGenerationCancelRevision !== cancelRevision;
    const isRerunTargetCurrent = () => !isRerunCancelled() && submittedTarget.isCurrent() && isMessageTargetCurrent(message, target, messageIndex);
    const warnIfRerunTargetChanged = stage => {
        if (isMessageTargetCurrent(message, target, messageIndex)) return false;
        warnRerunSkipped(stage);
        return true;
    };
    if (!isRerunTargetCurrent()) {
        warnIfRerunTargetChanged('before');
        return null;
    }

    const executionMode = getGlobalSettings().appendAgentsExecutionMode;
    let promptTransformResult;
    try {
        promptTransformResult = await runPromptTransformPasses(promptTransformAgents, message, 'normal', baselineText, messageIndex, {
            cancelRevision,
            isCurrent: isRerunTargetCurrent,
            stopOnFailure: true,
            stopOnFailureStatuses: RERUN_AGENT_STOP_STATUSES,
            executionMode,
            progressToast: true,
        });
    } catch (error) {
        if (isRerunCancelled()) {
            warnIfRerunTargetChanged('during');
            return null;
        }
        if (!isRerunTargetCurrent()) {
            warnIfRerunTargetChanged('during');
            return null;
        }
        console.warn('[InChatAgents] Rerun agents failed:', error);
        warnRerunIncomplete();
        return null;
    }

    const promptRuns = promptTransformResult.promptRuns;
    if (isRerunCancelled()) {
        warnIfRerunTargetChanged('during');
        return null;
    }
    if (promptTransformResult.cancelled) return null;
    if (!isRerunTargetCurrent() || promptTransformResult.staleTarget) {
        warnIfRerunTargetChanged('during');
        return null;
    }
    const promptRunsFailed = promptTransformResult.failed
        || promptRuns.some(run => RERUN_AGENT_FAILURE_STATUSES.has(String(run?.status ?? ''))
            && !(executionMode !== 'sequential' && isRefusedPromptTransformRun(run)));
    if (promptRunsFailed) {
        console.warn('[InChatAgents] Rerun agents left the reply unchanged because an Agent did not finish.',
            promptRuns.filter(run => RERUN_AGENT_FAILURE_STATUSES.has(String(run?.status ?? ''))));
        warnRerunIncomplete();
        return null;
    }

    let finalText = promptTransformResult.changed ? promptTransformResult.text : baselineText;
    const utilityBlocks = [];

    try {
        for (const agent of getRerunUtilityAgents(enabledAgents)) {
            if (isRerunCancelled()) {
                warnIfRerunTargetChanged('during');
                return null;
            }
            if (!isRerunTargetCurrent()) {
                warnIfRerunTargetChanged('during');
                return null;
            }
            if (!isAgentRuntimeAllowed(agent)) continue;
            const postProcess = agent.postProcess;
            switch (postProcess.type) {
                case 'append': {
                    if (!postProcess.appendText) break;
                    const appendedText = substituteParams(postProcess.appendText);
                    if (appendedText.trim()) {
                        finalText += appendedText;
                        utilityBlocks.push(appendedText);
                    }
                    break;
                }
            }
        }

        finalText = applyAgentRegexScriptsToText(enabledAgents, finalText, {
            characterOverride: message.name,
            includeDisplay: false,
        });
    } catch (error) {
        if (isRerunCancelled()) {
            warnIfRerunTargetChanged('during');
            return null;
        }
        if (!isRerunTargetCurrent()) {
            warnIfRerunTargetChanged('during');
            return null;
        }
        console.warn('[InChatAgents] Rerun agents could not apply post-processing:', error);
        warnRerunIncomplete();
        return null;
    }

    if (isRerunCancelled()) {
        warnIfRerunTargetChanged('during');
        return null;
    }
    if (!isRerunTargetCurrent()) {
        warnIfRerunTargetChanged('during');
        return null;
    }

    // Dialogue Colours may only change font markup. Keep the visible reply and
    // do not create an Undo step for a colour-only rerun result.
    if (getTransformChainText(finalText) === getTransformChainText(preRerunText)) {
        finalText = preRerunText;
    }

    let chatStateChanged = false;
    let messageDisplayChanged = false;
    const textChanged = finalText !== message.mes;

    if (textChanged) {
        if (!applyManualTargetWrite(submittedTarget, () => setPostProcessingText(message, finalText, getAgentPostProcessingTarget(message)))) {
            warnIfRerunTargetChanged('during');
            return null;
        }
        target.mes = finalText;
        chatStateChanged = true;
        messageDisplayChanged = true;
    }

    const metadataChanged = reconcileTrackerMetadata(enabledAgents) > 0;
    const runsChanged = updatePromptTransformRuns(message, promptRuns);
    if (metadataChanged || runsChanged) chatStateChanged = true;

    // A rerun can also remove earlier agent blocks without any new rewrite
    // being different from the baseline. Undo still has to restore the exact
    // reply the user saw before pressing the button.
    if (finalText !== preRerunText) {
        const historyRuns = promptRuns.some(run => run?.changed)
            ? promptRuns
            : [{ changed: true, agentName: 'Rerun agents', mode: 'rerun' }];
        if (recordAppliedTransformation(message, preRerunText, historyRuns, 'Rerun agents')) {
            chatStateChanged = true;
            messageDisplayChanged = true;
        }
    }

    const regexSnapshotChanged = updateMessageRegexSnapshot(message, enabledAgents, 'normal');
    if (regexSnapshotChanged) {
        chatStateChanged = true;
        messageDisplayChanged = true;
    }

    if (textChanged && !await syncPromptTransformMessageStateAsync(message, messageIndex)) {
        warnIfRerunTargetChanged('during');
        return null;
    }
    if (!isRerunTargetCurrent()) {
        warnIfRerunTargetChanged('during');
        return null;
    }

    setRerunProvenance(message, {
        baselineText,
        resultText: finalText,
        generatedBlocks: collectRerunAppliedAppendBlocks(promptRuns, utilityBlocks, { baselineText, finalText }),
    });
    chatStateChanged = true;

    if (chatStateChanged) {
        syncAssistantMessageStateToSwipe(message, messageIndex);
        saveChatDebouncedForAgent({ deferBackup: false });
    }

    if (messageDisplayChanged) {
        scheduleMessageRefresh(messageIndex, message, { deferBackup: true });
    }

    if (finalText !== preRerunText) {
        toastr.success('Agents rerun on this reply.', 'Rerun agents');
    } else {
        toastr.info('No agent changes were needed.', 'Rerun agents checked');
    }
    return null;
}
