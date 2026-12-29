import { generationBlockedNotice } from '../generation-outcome-ui.js';
import { withReadOnlyVariables } from '../variable-read-only.js';
/**
 * Submit, observe and read back the server's named Roleplay workflows.
 *
 * Ordinary replies use browser generation. Controls that require a saved-message
 * transaction, or an explicit background caller, name one server workflow and
 * hand over only what the user typed or what a saved extension had already written
 * down, and then observe the accepted
 * job. The durable write is the server's; the browser reloads the chat it wrote
 * and adopts the result facts it needs for its own bookkeeping.
 *
 * A submission that loses its response keeps its key, so the same request replays
 * instead of paying twice, and a reopened page reattaches to the accepted job and
 * reads its permanent receipt back rather than submitting anything again.
 */
import { getActiveNanoGptSamplerEvidence } from '../openai.js';
import { activateSendButtons, addOneMessage, chat, chat_metadata, deactivateSendButtons, extension_prompts, getActiveGenerationAcknowledgement, getCurrentChatId, getRequestHeaders, getThumbnailUrl, isChatSaving, isGenerating, keepChatReadingPositionOnNextLoad, refreshCurrentChatFromSaved, refreshSwipeButtons, saveChatConditional, saveSettings, setRoleplayJobControls, substituteParams, syncMesToSwipe, updateMessageBlock, willRunNativeRoleplayWorkflow } from '../../script.js';
import { event_types, eventSource } from '../events.js';
import { activeGenerationInterceptors, extension_settings, extensionNames, findExtension, getExtensionManifest } from '../extensions.js';
import { COMPANION_HISTORY_PROMPT_KEY_PREFIX } from '../extensions/in-chat-agents/companion/companion-shared.js';
import { selected_group } from '../group-chats.js';
import { cancelJob, listJobs, observeJob, TERMINAL } from '../jobs.js';
import { MacroRegistry } from '../macros/engine/MacroRegistry.js';
import { readBrowserMacros } from '../extensions/third-party/MacroEnhanced/src/custom/browser-store.js';
import { roleplayAccountStamp } from '../roleplay-save-chain.js';
import { getCurrentUserHandle } from '../user.js';
import { t } from '../i18n.js';
import { shownError } from '../shown-error.js';
import { getCurrentCharAvatar } from './context.js';
import { getRoleplaySourceMessageRevision } from './roleplay-source.js';
import { beginRoleplayReplacement } from './roleplay-replacement.js';
import { captureContentAnchor, captureVisibleMessageAnchor } from '../chat-render-lifecycle/anchor.js';
import { withAbortSignal } from '../abort.js';
import { imageInputIssueDetail, isImageInputIssue, markImageRefusalShown, roleplayImageOrigin } from '../prompt-media-policy.js';
import { callGenericPopup, POPUP_RESULT, POPUP_TYPE } from '../popup.js';
import { mewmoryReason } from '../mewmory/shown-reason.js';
import { needsTransferredDataRepair, roleplayKeptReplyNotice, roleplayReplyNotice } from '../roleplay-reply-notice.js';
import { roleplayFocusFromLocator, showRoleplayRecoveryToast } from '../roleplay-recovery-route.js';
import { LOST_ANSWER_DELAYS, isUnconfirmedSubmission, unconfirmedSubmissionError, waitForLostAnswer } from '../submission-outcome.js';
import { waitForSettingsSetup } from '../settings-setup.js';
import { STORY_DIRECTION_KEY, STORY_RULES_KEY } from '../story-prompt-keys.js';
import { uiText } from '../ui-text.js';
import { formatLocaleSlots } from '../localization-format.js';

const WORKFLOW_EVENT = 'neconyan:roleplay-workflow-finished';
const IMAGE_REFUSED_EVENT = 'neconyan:image-input-refused';
const RECONNECT_REASON = Symbol('roleplay-receipt-reconnect');
const STORY_RULES_DEPTH = 1;
const STORY_DIRECTION_DEPTH = 0;

const observed = new Map();
const pending = new Map();
const waiters = new Map();
const adopted = new Map();
const warnedAgentFailures = new Set();
const reading = new Map();
let busyName = null;
let currentJobId = null;
let activeReload = null;
let activeDiscovery = null;
const pendingKeptReplies = new Map();
let pendingKeptTimer = null;
let pendingKeptListeners = false;
const replyCapabilities = new Map();
const capabilityKey = (key, account) => JSON.stringify([account, key]);
function rememberReplyCapability(key, account, capabilities) {
    if (key && capabilities) replyCapabilities.set(capabilityKey(key, account), capabilities);
}
function knownReplyCapability(key, account) {
    return key ? replyCapabilities.get(capabilityKey(key, account)) ?? null : null;
}

function syncJobControls() {
    const entry = [...observed.entries()].find(([, value]) => value.isCurrent());
    setRoleplayJobControls(entry?.[0] ?? null, entry ? () => {
        requestRoleplayStop(entry[0], entry[1].account);
    } : null, { background: entry?.[1].stage === 'companions' });
}

/**
 * One DEBUG line per accepted submission, naming the workflow the server owns.
 * Browsers hide DEBUG output behind the devtools filter by default, which is
 * the wanted behaviour for lines the ordinary user never needs to see.
 */
function logRoleplayAccepted(name) {
    console.debug('Roleplay workflow accepted', { name });
}

/** One DEBUG line per refusal, naming the single condition that refused it. */
function logRoleplayRefusal(fields) {
    console.debug('Roleplay workflow refused', fields);
}

/**
 * One promise per accepted key, resolved by whichever path reaches the durable
 * write first: the job observer or the receipt readback. A caller that must not
 * continue until the write is durable (Story Mode records its cut from the saved
 * result) waits on this, so the host generation call resolves after the reload.
 */
function awaitFinished(key) {
    let settled = null;
    const promise = new Promise(resolve => { settled = resolve; });
    const set = waiters.get(key) ?? new Set();
    set.add(settled);
    waiters.set(key, set);
    return promise;
}

function settleFinished(key, receipt) {
    const set = waiters.get(key);
    if (!set) return;
    waiters.delete(key);
    for (const resolve of set) resolve(receipt);
}

/** The named vocabulary a control may ask for. The server owns the mapping. */
export const ROLEPLAY_WORKFLOW_NAMES = Object.freeze([
    'roleplay.reply', 'roleplay.continue', 'roleplay.swipe', 'roleplay.correct',
    'story.passage', 'story.swipe', 'guided.response', 'guided.swipe', 'guided.regenerate', 'guided.correction',
    'deep-swipe.reply', 'deep-swipe.user',
]);

/**
 * Which message each named workflow answers, mirroring the server's own anchor.
 * The browser resolves the index so the server's independent derivation agrees:
 * a reply answers the whole chat including the user message just written, a
 * continuation answers the last block whoever wrote it (the host continues the
 * composer text it just added), a swipe or a correction answers the last model
 * message, and a Deep Swipe answers the message the user chose.
 */
export const ROLEPLAY_WORKFLOW_ANCHORS = Object.freeze({
    'roleplay.reply': 'end', 'roleplay.continue': 'block', 'roleplay.swipe': 'assistant',
    'roleplay.correct': 'assistant', 'story.passage': 'block', 'story.swipe': 'assistant',
    'guided.response': 'end', 'guided.swipe': 'assistant', 'guided.regenerate': 'assistant', 'guided.correction': 'assistant',
    'deep-swipe.reply': 'chosen', 'deep-swipe.user': 'chosen',
});

/**
 * A named workflow is only possible for one protected solo chat with a saved
 * connection. Anything else (a group turn, an unbound account, a quiet or
 * impersonation generation) has no server workflow and must not pretend to have one.
 */
export function isNativeRoleplayWorkflowReady() {
    try {
        roleplayAccountStamp();
    } catch {
        return false;
    }
    const locator = currentLocator();
    return Boolean(locator?.chat && locator.avatar);
}

function currentLocator() {
    const chatName = String(getCurrentChatId() || '').replace(/\.jsonl$/, '');
    const avatar = String(getCurrentCharAvatar() || '');
    if (!chatName || !avatar) return null;
    return { chat: chatName, avatar, group: false };
}

function matchesCurrentWorkflowLocator(locator) {
    if (!locator || String(getCurrentChatId() || '').replace(/\.jsonl$/, '') !== locator.chat) return false;
    // Sending a group message temporarily selects its speaker. That is still a
    // group chat, so the speaker's avatar must not block its saved reply readback.
    if (locator.group) return Boolean(selected_group) && String(selected_group) === locator.groupId;
    return !selected_group && currentLocator()?.avatar === locator.avatar;
}

/** The last block the host would continue, whoever wrote it, skipping hidden system blocks. */
export function finalBlockMessageIndex() {
    for (let index = chat.length - 1; index >= 0; index -= 1) {
        if (chat[index]?.is_system !== true) return index;
    }
    return null;
}

/** The saved chat's own final model message, which is what a swipe or correction answers. */
export function finalModelMessageIndex() {
    for (let index = chat.length - 1; index >= 0; index -= 1) {
        const message = chat[index];
        if (message?.is_user !== true && message?.role !== 'user' && message?.is_system !== true) return index;
    }
    return null;
}

function messageRevisionAt(index, name) {
    const message = chat[index];
    if (!message) throw new Error(uiText('The message this workflow answers is no longer in the chat.'));
    return getRoleplaySourceMessageRevision(message, name);
}

/**
 * Resolve the page's macros in text a control hands over, as the browser prompt
 * would have. Returns null when a macro survives, so the caller keeps its own path.
 */
export function resolvePageText(value) {
    const text = String(substituteParams(String(value ?? '')) ?? '').trim();
    return text.includes('{{') ? null : text;
}

function pagePromptText(key) {
    const value = extension_prompts[key]?.value;
    if (typeof value !== 'string' || !value.trim()) return '';
    return String(substituteParams(value) ?? '').trim();
}

/** The Story Mode prompt the page carries right now, if Story Mode is shaping this chat. */
function storyPrompt() {
    const rules = pagePromptText(STORY_RULES_KEY);
    if (!rules || rules.includes('{{')) return null;
    const direction = pagePromptText(STORY_DIRECTION_KEY);
    return { rules, rulesDepth: STORY_RULES_DEPTH,
        direction: direction.includes('{{') ? '' : direction,
        directionDepth: STORY_DIRECTION_DEPTH };
}

/** Prompts the server rebuilds itself from the saved chat, card, persona and lorebooks. */
const SERVER_PROMPT_KEYS = new Set(['2_floating_prompt', 'PERSONA_DESCRIPTION', '__STORY_STRING__', 'QUIET_PROMPT', '3_vectors', '4_vectors_data_bank']);
/** A background job does not search again, so it sends the results the page already holds. */
const VECTOR_PROMPT_KEYS = new Set(['3_vectors', '4_vectors_data_bank']);
const SERVER_PROMPT_PREFIXES = ['DEPTH_PROMPT', 'customDepthWI', 'customWIOutlet_', COMPANION_HISTORY_PROMPT_KEY_PREFIX];
/** Prompts written by work the server decides itself; text from them has no faithful page copy. */
const POLICY_PROMPT_PREFIXES = ['inchat_agent_', 'pathfinder_'];
const PAGE_KEY = /^[a-zA-Z0-9_-]{1,120}$/;
const PAGE_ROLES = ['system', 'user', 'assistant'];
const MAX_PAGE_PROMPTS = 32;
const MAX_PAGE_BYTES = 120 * 1024;
const SETTINGS_PROOF_ATTEMPTS = 10;

const DOOMS_EXTENSION_ID = 'third-party/Dooms-Enhancement-Suite';
const DOOMS_DISPLAY_NAME = 'Doom\'s Enhancement Suite';
const DOOMS_HOME_PAGE_PATH = '/dangerdaza/dooms-enhancement-suite';

function normalizedExtensionId(value) {
    return String(value ?? '').replace(/^\/+/, '').toLowerCase();
}

function isDoomsExtensionName(name) {
    return normalizedExtensionId(name) === normalizedExtensionId(DOOMS_EXTENSION_ID);
}

function isDoomsExtensionManifest(manifest) {
    if (!manifest || typeof manifest !== 'object') return false;
    const homepage = manifest.homepage ?? manifest.homePage;
    if (typeof homepage === 'string') {
        try {
            const url = new URL(homepage);
            if (['http:', 'https:'].includes(url.protocol)
                && ['github.com', 'www.github.com'].includes(url.hostname.toLowerCase())
                && url.pathname.replace(/\/+$/, '').toLowerCase() === DOOMS_HOME_PAGE_PATH) {
                return true;
            }
        } catch {
            // A malformed homepage is not an identity match.
        }
    }
    return manifest.display_name === DOOMS_DISPLAY_NAME;
}

/**
 * Doom's Enhancement Suite writes prompt and tracker state from browser callbacks
 * the server replay cannot reproduce. While it is installed, enabled and switched
 * on inside its own settings, keep ordinary replies on the browser path. Its
 * manifest identity, not its function names, survives a renamed install; the
 * manager's installed list keeps a stale saved settings key from matching after
 * an uninstall.
 * @returns {string|null} The installed extension name, or null when native is safe.
 */
export function activeDoomsEnhancementSuite() {
    const candidates = new Set([DOOMS_EXTENSION_ID, ...(Array.isArray(extensionNames) ? extensionNames : [])]);
    for (const candidate of candidates) {
        const manifest = getExtensionManifest(candidate);
        if (!manifest || (!isDoomsExtensionName(candidate) && !isDoomsExtensionManifest(manifest))) continue;
        const installed = findExtension(candidate);
        if (!installed?.enabled) continue;
        const saved = extension_settings?.[installed.name];
        if (saved && typeof saved === 'object' && saved.enabled === false) continue;
        return installed.name;
    }
    return null;
}

/** Check browser-only hooks and prompt macros before a saved Story rewrite is offered. */
export function storyRewriteInterceptorIssue() {
    if (activeDoomsEnhancementSuite()) return 'Doom’s Enhancement Suite changes this story prompt in the browser.';
    if (activeGenerationInterceptors().some(({ key }) => !['DialogueColorsInterceptor', 'vectors_rearrangeChat'].includes(key))) {
        return 'A live generation interceptor changes this story prompt in the browser.';
    }
    return '';
}

export function previewStoryPageText(value) {
    return String(value).includes('{{') ? withReadOnlyVariables(() => resolvePageText(value)) : value;
}

/**
 * The prompt additions only this page knows about, resolved as the browser uses them.
 * Null means this workflow cannot carry a page contribution faithfully. The name 'quiet' is a
 * plain background prompt, which the page then builds itself.
 */
export async function capturePagePrompts(name, collector = null) {
    const refuse = label => {
        if (typeof collector === 'function') collector(label);
        else logRoleplayRefusal({ name, reason: label });
        return null;
    };
    const quiet = name === 'quiet';
    if (activeDoomsEnhancementSuite()) return refuse('dooms-enhancement-suite');
    for (const interceptor of activeGenerationInterceptors()) {
        if (interceptor.key === 'DialogueColorsInterceptor') {
            if (!quiet && await dialogueColorsReady()) await globalThis[interceptor.key]([], 0, () => {}, 'normal');
            continue;
        }
        if (interceptor.key === 'vectors_rearrangeChat') {
            continue;
        }
        return refuse('interceptor');
    }
    const page = [];
    let bytes = 0;
    for (const key of Object.keys(extension_prompts).sort()) {
        const entry = extension_prompts[key];
        if (!entry || typeof entry.value !== 'string' || !entry.value.trim()) continue;
        if ((SERVER_PROMPT_KEYS.has(key) && !(quiet && VECTOR_PROMPT_KEYS.has(key))) || SERVER_PROMPT_PREFIXES.some(prefix => key.startsWith(prefix))) continue;
        // The job cannot check this text against lorebooks, or remove it when the reply ends.
        if (quiet && (entry.scan || entry.ephemeral)) return refuse(entry.scan ? 'scan' : 'ephemeral');
        if (Number(entry.position) === -1) continue;
        if ((name === 'story.passage' || name === 'story.swipe') && (key === STORY_RULES_KEY || key === STORY_DIRECTION_KEY)) continue;
        if (POLICY_PROMPT_PREFIXES.some(prefix => key.startsWith(prefix))) return refuse('policy-prefix');
        if (entry.scan) return refuse('scan');
        if (typeof entry.filter === 'function') {
            try {
                if (!await entry.filter()) continue;
            } catch {
                return refuse('filter-error');
            }
        }
        const content = pagePromptText(key);
        if (!content) continue;
        const position = Number(entry.position);
        const depth = Number(entry.depth ?? 0);
        const role = PAGE_ROLES[Number(entry.role ?? 0)];
        if (content.includes('{{')) return refuse('macro');
        if (!PAGE_KEY.test(key)) return refuse('key');
        if (![0, 1, 2].includes(position)) return refuse('position');
        if (!Number.isSafeInteger(depth) || depth < 0 || depth > 10000) return refuse('depth');
        if (!role) return refuse('role');
        bytes += new TextEncoder().encode(content).length;
        page.push({ key, content, position, depth, role });
        if (page.length > MAX_PAGE_PROMPTS || bytes > MAX_PAGE_BYTES) return refuse('size');
    }
    return page;
}

const SCRIPT_INJECT_PREFIX = 'script_inject_';

/**
 * A reopened chat can hold a saved /inject before the page has materialized it
 * as an extension prompt. Materialized injects are judged by
 * capturePagePrompts; this covers the entries it cannot see yet.
 */
export function hasUnmaterializedPageInjections() {
    const injects = chat_metadata?.script_injects;
    if (!injects || typeof injects !== 'object' || Array.isArray(injects)) return false;
    return Object.entries(injects).some(([id, inject]) => {
        if (!inject || typeof inject.value !== 'string' || !inject.value.trim()) return false;
        if (Number(inject.position) === -1) return false;
        return !extension_prompts[`${SCRIPT_INJECT_PREFIX}${id}`];
    });
}

/**
 * A group server turn has no page-prompt payload, so any page addition keeps the
 * browser in charge. Returns true when the page has an addition that would
 * otherwise be lost.
 */
export async function groupPagePromptsBlocked(collector = null) {
    const page = await capturePagePrompts('group.reply', collector);
    if (!Array.isArray(page)) return true;
    return page.length > 0 || hasUnmaterializedPageInjections();
}

const DIALOGUE_COLORS_EXTENSION = 'sillytavern-character-colors';

async function dialogueColorsReady() {
    const disabled = (extension_settings.disabledExtensions ?? [])
        .some(name => String(name).replace(/^third-party\//, '') === DIALOGUE_COLORS_EXTENSION);
    if (disabled) return false;
    // The bootstrap publishes this guard before loading the saved settings.
    const runtime = globalThis.__dialogueColorsRuntime_v1;
    if (!runtime && typeof globalThis.DialogueColorsInterceptor !== 'function') return false;
    await runtime?.ready;
    if (!runtime?.initialized) throw new Error(uiText('Dialogue Colors did not finish loading. Reload the page before trying again.'));
    return true;
}

let dialogueColorsModule = null;

function loadDialogueColorsModule() {
    dialogueColorsModule ??= import('../extensions/third-party/sillytavern-character-colors/src/main.js').catch(error => {
        dialogueColorsModule = null;
        throw error;
    });
    return dialogueColorsModule;
}

/** Resolve the already-running extension's module early; a busy page can delay a fresh import by a few hundred milliseconds at send time. */
function prewarmDialogueColorsModule() {
    if (!globalThis.__dialogueColorsRuntime_v1?.initialized) return;
    void loadDialogueColorsModule().catch(() => {});
}

/** Capture the loaded extension's real macro, after its saved settings are ready. */
async function loadedDialogueColorsMacro() {
    if (!await dialogueColorsReady()) return '';
    const { resolveDialogueColorsMacro } = await loadDialogueColorsModule();
    const value = resolveDialogueColorsMacro();
    if (typeof value !== 'string') throw new Error(uiText('Dialogue Colors could not prepare its prompt instruction.'));
    return value;
}

/** The optional page-captured bundled macros that travel with one submission. */
export async function captureBundledMacros() {
    return { dialoguecolors: await loadedDialogueColorsMacro() };
}

const BROWSER_MACRO_NAME = /^[a-zA-Z][\w-]*$/;
const MAX_BROWSER_MACRO_NAME_LENGTH = 512;
const MAX_BROWSER_MACROS = 512;

/**
 * The names of stored browser macros and custom macros currently registered.
 * The registry lists primaries and their `me-` aliases as separate entries, so a
 * name the prompt can use is a name the server must refuse. Only names travel:
 * a template or its output would be page-private text and never leaves here.
 * Reading the pure storage module also covers a disabled experimental parser,
 * without loading any extension UI or DOM code.
 */
export function captureBrowserMacros() {
    const names = [];
    const seen = new Set();
    const add = value => {
        if (typeof value !== 'string') return;
        const name = value.trim().toLowerCase();
        if (!name || name.length > MAX_BROWSER_MACRO_NAME_LENGTH || !BROWSER_MACRO_NAME.test(name) || seen.has(name) || names.length >= MAX_BROWSER_MACROS) return;
        seen.add(name);
        names.push(name);
    };
    for (const macro of readBrowserMacros({ account: getCurrentUserHandle() })) {
        if (macro.enabled === false) continue;
        add(macro.name);
        add(`me-${macro.name}`);
    }
    for (const macro of MacroRegistry.getAllMacros()) {
        if (macro?.category === 'enhanced-custom') add(macro.name);
    }
    return names;
}

/** The one place that turns a generation type into the named workflow the server owns. */
export function roleplayWorkflowNameFor(type, { quiet = false, storySwipe = false } = {}) {
    if (quiet) return null;
    if (type === 'normal') return 'roleplay.reply';
    if (type === 'swipe') return storySwipe && storyPrompt() ? 'story.swipe' : 'roleplay.swipe';
    if (type === 'regenerate') return 'roleplay.correct';
    if (type === 'continue') return storyPrompt() ? 'story.passage' : 'roleplay.continue';
    return null;
}

function workflowIntent(name) {
    return name === 'story.passage' || name === 'story.swipe' ? { prompt: storyPrompt() } : {};
}

function createKey(name) {
    const random = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    return `roleplay-workflow:${name}:${random}`;
}

const RECEIPT_READ_TIMEOUT = 4000;

/**
 * Ask the server about a submission whose answer never arrived. A phone that
 * suspends the page while the request is in flight rejects the fetch although
 * the server may have accepted the work, so the receipt of the exact key is
 * read before anyone calls the request refused. The server answers a key it
 * never accepted with no receipt, which has to be seen twice because the
 * request may still be on its way.
 *
 * Resolves with the accepted job, shaped like the submit answer it replaces.
 * Throws the original error when the server confirms nothing was accepted, and
 * SUBMISSION_UNCONFIRMED when it could not be asked at all; the key then stays
 * pending, so the next identical send replays it instead of paying twice.
 */
async function answerLostSubmission(payload, account, cause) {
    let unanswered = 0;
    for (const delay of LOST_ANSWER_DELAYS) {
        await waitForLostAnswer(delay);
        if (account !== getCurrentUserHandle()) throw new Error('account_changed');
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(new DOMException('The workflow receipt timed out.', 'TimeoutError')), RECEIPT_READ_TIMEOUT);
        let receipt;
        try {
            receipt = await readReceipt(payload.key, account, controller.signal);
        } catch (error) {
            if (error?.message === 'account_changed') throw error;
            continue;
        } finally {
            clearTimeout(timeout);
        }
        if (receipt?.accepted && receipt.jobId) {
            return {
                key: payload.key,
                name: payload.name,
                jobId: receipt.jobId,
                created: false,
                state: receipt.state ?? null,
                ...(receipt.result ? { result: receipt.result } : {}),
                capabilities: receipt.capabilities ?? null,
            };
        }
        if (receipt?.accepted === false) unanswered += 1;
        if (unanswered >= 2) throw cause;
    }
    throw unconfirmedSubmissionError(payload.key, t`Neconyan could not confirm whether the server started this request. Check your connection, then look for its result before trying again.`);
}

async function postSubmission(payload, account, url = '/api/roleplay/workflow/submit') {
    let response;
    try {
        response = await fetch(url, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { ...getRequestHeaders(), 'Content-Type': 'application/json', 'X-Neconyan-Account': account },
            body: JSON.stringify(payload),
        });
    } catch (error) {
        // The request got no answer. The server may have taken the work (a suspended
        // phone rejects the request after sending it), so its receipt decides instead
        // of the caller's refusal toast.
        return answerLostSubmission(payload, account, error);
    }
    const body = await response.json().catch(() => null);
    if (account !== getCurrentUserHandle()) throw new Error('account_changed');
    // One notice for an image refusal, whichever route asked (see showImageChoiceNotice in prompt-media-ui.js); callers show no second toast.
    // Its origin is the chat this request was for (payload.source.locator), not the chat open when the refusal arrives. The error is
    // recorded as shown first, so Send treats it as handled (isReportedImageRefusal) instead of raising it again.
    if (!response.ok) {
        const error = Object.assign(new Error(body?.error || formatLocaleSlots(uiText('The ${0} workflow was refused (${1}).'), payload.name, response.status)), { status: response.status, body });
        if (isImageInputIssue(body)) {
            markImageRefusalShown(error);
            globalThis.dispatchEvent(new CustomEvent(IMAGE_REFUSED_EVENT, { detail: imageInputIssueDetail(body, roleplayImageOrigin(payload.source?.locator, account)) }));
        }
        throw error;
    }
    if (!body) {
        // The answer arrived but its body was lost on the way back, which says nothing about the job.
        return answerLostSubmission(payload, account, Object.assign(new Error(formatLocaleSlots(uiText('The ${0} workflow gave an unreadable answer.'), payload.name)), { status: response.status, body: null }));
    }
    return body;
}

async function readReceipt(key, account, signal) {
    const response = await withAbortSignal(fetch(`/api/roleplay/workflow/receipt?key=${encodeURIComponent(key)}`, {
        credentials: 'same-origin',
        headers: { ...getRequestHeaders(), 'X-Neconyan-Account': account },
        signal,
    }), signal);
    const body = await withAbortSignal(
        response.json().catch(error => {
            if (signal?.aborted) throw signal.reason ?? error;
            return null;
        }),
        signal,
    );
    signal?.throwIfAborted();
    if (account !== getCurrentUserHandle()) throw new Error('account_changed');
    if (!response.ok) throw Object.assign(new Error(body?.error || uiText('The workflow receipt could not be read.')), { status: response.status, body });
    return body;
}

function announce(detail) {
    globalThis.dispatchEvent(new CustomEvent(WORKFLOW_EVENT, { detail }));
}

function reconnectReading(entry) {
    if (!entry || entry.settled || !entry.controller || entry.controller.signal.aborted) return;
    entry.controller.abort(RECONNECT_REASON);
}

function warnAgentFailure(receipt, id, { account, locator }) {
    if (receipt.state !== 'closed' || receipt.result?.agentsFailed !== true || warnedAgentFailures.has(id)
        || account !== getCurrentUserHandle() || !matchesCurrentWorkflowLocator(locator)
        || globalThis.document?.visibilityState === 'hidden') return;
    warnedAgentFailures.add(id);
    const messageIndex = chat.findIndex(message => {
        const savedReply = message.extra?.roleplay_workflow_reply;
        return savedReply?.rootJobId === receipt.jobId && savedReply?.childJobId === receipt.result.childJobId;
    });
    const message = chat[messageIndex];
    const target = message && !message.is_user && !message.is_system ? { message, messageIndex, account, locator } : null;
    showRerunAgentsToast(options => globalThis.toastr?.warning?.(
        t`Your reply was saved, but some Agents could not finish. Unfinished Agent changes were skipped.`,
        t`Agents did not finish`,
        options,
    ), target);
}

/**
 * The reply a stopped-reply notice can offer Rerun agents for: the saved
 * model reply, while this chat is open and Agents would run on it.
 */
async function keptReplyRerunTarget(messageIndex, { account, locator }) {
    const message = Number.isSafeInteger(messageIndex) ? chat[messageIndex] : null;
    if (!message || message.is_user || message.is_system) return null;
    try {
        const { hasSavedReplyAgentWork } = await import('../extensions/in-chat-agents/agent-runner.js');
        if (!await hasSavedReplyAgentWork(messageIndex)) return null;
    } catch (error) {
        console.warn('[roleplay-workflow] Could not check Agents for the saved reply.', error);
        return null;
    }
    if (chat[messageIndex] !== message || account !== getCurrentUserHandle() || !matchesCurrentWorkflowLocator(locator)) return null;
    return { message, messageIndex, account, locator };
}

/** A stopped reply's notice; a reply kept in the chat can rerun its Agents from it. */
async function showStoppedReplyNotice(failure, { kept = false, messageIndex = null, account, locator }) {
    const notice = roleplayReplyNotice(failure.error, failure.state, { kept });
    const target = kept ? await keptReplyRerunTarget(messageIndex, { account, locator }) : null;
    if (!target) {
        if (needsTransferredDataRepair(notice)) showRoleplayRecoveryToast(notice.message, notice.title, roleplayFocusFromLocator(locator));
        else globalThis.toastr?.error?.(notice.message, notice.title);
        return;
    }
    showRerunAgentsToast(options => globalThis.toastr?.error?.(notice.message, notice.title, options), target);
}

/**
 * Shows a toast about one saved reply. With a target it stays up and carries
 * Rerun agents, which runs only while that reply is selected and unchanged.
 */
function showRerunAgentsToast(show, target) {
    let dismissed = false;
    const toast = show(target ? { timeOut: 0, extendedTimeOut: 0, tapToDismiss: false, closeButton: true, onCloseClick: () => { dismissed = true; } } : undefined);
    if (!target || !toast) return;

    const { message, messageIndex, account, locator } = target;
    const revision = getRoleplaySourceMessageRevision(message);
    const text = message.mes || '';
    const swipeId = message.swipe_id ?? 0;
    const isCurrent = () => account === getCurrentUserHandle() && matchesCurrentWorkflowLocator(locator)
        && chat[messageIndex] === message && (message.swipe_id ?? 0) === swipeId;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'menu_button menu_button_primary neconyan-rerun-agents';
    button.textContent = t`Rerun agents`;
    button.addEventListener('click', async event => {
        event.preventDefault();
        event.stopPropagation();
        if (dismissed || button.disabled) return;
        button.disabled = true;
        try {
            const { isDialogueColourOnlyChange, rerunSavedReplyAgentsOnMessage } = await import('../extensions/in-chat-agents/agent-runner.js');
            if (dismissed) return;
            // Dialogue Colors may recolour the saved reply after it lands; that is not a change to its words.
            const unchanged = getRoleplaySourceMessageRevision(message) === revision
                || (getRoleplaySourceMessageRevision({ ...message, mes: text }) === revision
                    && isDialogueColourOnlyChange(text, message.mes));
            if (!isCurrent() || !unchanged) {
                globalThis.toastr?.clear?.(toast, { force: true });
                globalThis.toastr?.info?.(t`That saved reply is no longer selected or has changed. Use its message menu to rerun Agents.`);
                return;
            }
            if (isGenerating()) {
                button.disabled = false;
                globalThis.toastr?.info?.(t`Wait for the current reply to finish, then rerun Agents.`);
                return;
            }
            dismissed = true;
            globalThis.toastr?.clear?.(toast, { force: true });
            await rerunSavedReplyAgentsOnMessage(messageIndex, { isCurrent });
        } catch (error) {
            button.disabled = false;
            console.warn('[roleplay-workflow] Saved reply Agents could not be rerun.', error);
            globalThis.toastr?.error?.(t`Agents could not be rerun. Try again from the reply’s message menu.`);
        }
    });
    toast.find('.toast-message').append(button);
}

/**
 * The readback of one accepted workflow: the receipt is the authority, the chat is
 * reloaded from the server that wrote it, and the named control adopts its facts.
 * A receipt that is not closed yet is retried, never resubmitted.
 */
function readback(key, name, options) {
    const id = JSON.stringify([options.account, key]);
    const existing = reading.get(id);
    if (existing) {
        if (!options.passive) existing.options.passive = false;
        if (options.reconnect) reconnectReading(existing);
        return existing.promise;
    }
    if (adopted.has(id)) {
        const receipt = adopted.get(id);
        warnAgentFailure(receipt, id, options);
        settleFinished(key, receipt);
        return Promise.resolve(receipt);
    }
    const shared = { options: { ...options }, controller: null, settled: false };
    shared.promise = readbackReceipt(key, name, shared, id).finally(() => reading.delete(id));
    reading.set(id, shared);
    return shared.promise;
}

/**
 * Where the live reply sits on screen, so saving it does not move the page.
 * When the preview row's top is at or below the chat viewport top (`previewTop >= 0`),
 * the row itself is anchored so earlier messages and the row's top edge stay put
 * while the taller saved header grows downwards; when the row's top is above the
 * viewport, the reply's own text is anchored instead. The row above remains a
 * fallback for a window that does not render the reply yet. A group receipt names
 * the final saved speaker, so its last row is anchored only when the preview still
 * shows that same child; an incomplete group preview falls back to the preceding row.
 * @param {{result?: {childJobId?: string, speakers?: Array<object>}|null, keptReply?: {messageIndex?: number}}|null} [receipt] Saved workflow receipt, when one is available.
 * @returns {{messageId: string|number, offsetTop: number, part: string|null, content?: object, fallback: {messageId: string|number, offsetTop: number}|null}|null}
 */
export function finishedReplyReadingAnchor(receipt = null) {
    const chatNode = globalThis.document?.querySelector?.('#chat');
    const preview = chatNode?.querySelector('#neconyan-roleplay-preview');
    if (!preview) return null;
    const chatTop = chatNode.getBoundingClientRect().top;
    const previewText = preview.querySelector?.('.mes_text');
    const previewTop = preview.getBoundingClientRect().top - chatTop;
    // When the reader scrolled up so the preview sits below the viewport, anchor
    // the row they are actually reading instead of the off-screen preview.
    if (Number.isFinite(chatNode.clientHeight) && chatNode.clientHeight > 0 && previewTop >= chatNode.clientHeight - 1) {
        const visibleAnchor = readerReadingAnchor();
        if (visibleAnchor) return visibleAnchor;
    }
    const anchorText = Boolean(previewText) && previewTop < -1;
    const offsetTop = anchorText ? previewText.getBoundingClientRect().top - chatTop : previewTop;
    const part = anchorText ? '.mes_text' : null;
    // The saved copy can differ from the preview above the reader's line, so
    // the visible paragraphs are carried along with the top of the text.
    const content = anchorText ? captureContentAnchor(chatNode, previewText) : null;
    let above = preview.previousElementSibling;
    while (above && !above.matches('.mes[mesid]')) above = above.previousElementSibling;
    const fallback = above
        ? { messageId: above.getAttribute('mesid'), offsetTop: above.getBoundingClientRect().top - chatTop }
        : null;
    const anchorFor = messageId => ({
        messageId,
        offsetTop,
        part,
        ...(content ? { content } : {}),
        fallback,
    });
    // Recovery may append thinking beside the unchanged swipe source. The
    // receipt identifies that new row even though it has not been drawn yet.
    const keptIndex = receipt?.keptReply?.messageIndex;
    if (Number.isSafeInteger(keptIndex) && keptIndex >= 0) return anchorFor(keptIndex);
    const replacement = chatNode.querySelector('[data-roleplay-replacement]');
    const speakers = receipt?.result?.speakers;
    if (!replacement && Array.isArray(speakers) && speakers.length > 0) {
        const savedChild = receipt?.result?.childJobId;
        const previewChild = preview.dataset?.roleplayChild;
        if (previewChild && savedChild !== null && savedChild !== undefined
            && String(previewChild) === String(savedChild)) {
            return anchorFor(chat.length + speakers.length - 1);
        }
        return fallback ? { ...fallback, part: null, fallback: null } : null;
    }
    const messageId = replacement ? Number(replacement.dataset.roleplayReplacement) : chat.length;
    return anchorFor(messageId);
}

/**
 * A terminal stop or failure reads its receipt with a few short retries before
 * deciding whether the page may save its own preview. A server that advertises
 * the kept-reply capability already wrote the authoritative chat, so the
 * visible preview is never saved a second time by this page.
 */
async function readTerminalReceipt(key, account) {
    let last = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(new DOMException('Reply receipt timed out.', 'TimeoutError')), 2500);
        let receipt = null;
        let failed = false;
        try {
            receipt = await readReceipt(key, account, controller.signal);
        } catch (error) {
            if (error?.message === 'account_changed' || account !== getCurrentUserHandle()) return null;
            if (error?.status >= 400 && error.status < 500) return null;
            failed = true;
        } finally {
            clearTimeout(timeout);
        }
        if (!failed && receipt) {
            last = receipt;
            rememberReplyCapability(key, account, receipt.capabilities);
        }
        if (!failed && (!receipt?.capabilities?.keptReply || !receipt.keptReplyPending)) return receipt;
        if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 200 * (attempt + 1)));
    }
    // A last receipt that still names the keeper capability is enough to stop
    // this page saving its own copy, even if the keeper write was still running.
    return last;
}

/** Reload the chat the server kept, without moving the reader away from the reply. */
async function probeServerReplyCapability(key, account) {
    if (!key) return null;
    const known = knownReplyCapability(key, account);
    if (known) return known;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(new DOMException('Reply capability check timed out.', 'TimeoutError')), 3000);
    try {
        const receipt = await readReceipt(key, account, controller.signal);
        rememberReplyCapability(key, account, receipt?.capabilities);
        return receipt?.capabilities ?? null;
    } catch { /* An older server or a failed read keeps the legacy fallback. */ return null; } finally {
        clearTimeout(timeout);
    }
}

function requestRoleplayStop(jobId, account) {
    void cancelJob(jobId, { account, reason: 'user_cancelled' }).catch(error => {
        console.warn('Roleplay stop request failed:', error);
        if (account === getCurrentUserHandle()) globalThis.toastr?.warning?.('Stop could not reach the server. Try again.');
    });
}

function schedulePendingKeptReply() {
    if (pendingKeptTimer || document.visibilityState === 'hidden') return;
    const entries = [...pendingKeptReplies.values()].filter(entry => entry.account === getCurrentUserHandle()
        && matchesCurrentWorkflowLocator(entry.locator) && !entry.reading);
    if (!entries.length) return;
    pendingKeptTimer = setTimeout(() => {
        pendingKeptTimer = null;
        void flushPendingKeptReply();
    }, entries.some(entry => entry.attempts < 40) ? 500 : 2000);
}

function ensurePendingKeptListeners() {
    if (pendingKeptListeners || typeof document === 'undefined') return;
    pendingKeptListeners = true;
    document.addEventListener?.('visibilitychange', () => {
        if (document.visibilityState !== 'hidden') void flushPendingKeptReply();
    });
    globalThis.addEventListener?.('pageshow', () => { void flushPendingKeptReply(); });
}

function rememberPendingKeptReply(key, receipt, locator, account, failure, cleanup, noticeOnly) {
    forgetPendingKeptReply(key, account);
    pendingKeptReplies.set(JSON.stringify([account, key]), { key, receipt, locator, account, failure, cleanup, noticeOnly, attempts: 0 });
    ensurePendingKeptListeners();
    schedulePendingKeptReply();
}

function forgetPendingKeptReply(key, account) {
    const id = JSON.stringify([account, key]);
    const entry = pendingKeptReplies.get(id);
    pendingKeptReplies.delete(id);
    entry?.cleanup();
}

async function flushPendingKeptReply() {
    let adoptedAny = false;
    for (const [id, entry] of pendingKeptReplies) {
        const isCurrent = () => entry.account === getCurrentUserHandle() && matchesCurrentWorkflowLocator(entry.locator);
        if (!isCurrent()) { entry.cleanup(); continue; }
        if (entry.reading || document.visibilityState === 'hidden') continue;
        entry.attempts += 1;
        if (busyName || isGenerating() || isChatSaving) continue;
        entry.reading = true;
        try {
            if (!entry.noticeOnly) {
                const latest = await readTerminalReceipt(entry.key, entry.account);
                if (latest) entry.receipt = latest;
                if (entry.receipt?.keptReplyPending || !isCurrent() || document.visibilityState === 'hidden'
                    || !await reloadKeptReplyChat(entry.receipt, entry.locator, entry.account)) continue;
            }
            if (pendingKeptReplies.get(id) !== entry || !isCurrent()) continue;
            forgetPendingKeptReply(entry.key, entry.account);
            adoptedAny = true;
            const kept = entry.receipt?.keptReply ?? null;
            if (kept?.state === 'failed') {
                const notice = roleplayKeptReplyNotice({ state: entry.failure?.state ?? 'failed', error: kept.error });
                globalThis.toastr?.error?.(notice.message, notice.title);
            } else if (entry.failure && entry.failure.state !== 'cancelled') {
                await showStoppedReplyNotice(entry.failure, { kept: kept?.state === 'done', messageIndex: kept?.messageIndex,
                    account: entry.account, locator: entry.locator });
            }
        } finally {
            entry.reading = false;
        }
    }
    schedulePendingKeptReply();
    return adoptedAny;
}

async function reloadKeptReplyChat(receipt, locator, account) {
    if (account !== getCurrentUserHandle() || !matchesCurrentWorkflowLocator(locator)) return false;
    try {
        if (activeReload) await activeReload;
        if (account !== getCurrentUserHandle() || !matchesCurrentWorkflowLocator(locator)) return false;
        const anchor = (Number.isSafeInteger(receipt?.keptReply?.messageIndex)
            ? messageReadingAnchor(receipt.keptReply.messageIndex) : null) ?? finishedReplyReadingAnchor(receipt);
        activeReload = Promise.resolve()
            .then(() => {
                keepChatReadingPositionOnNextLoad(anchor);
                return refreshCurrentChatFromSaved();
            })
            .finally(() => {
                keepChatReadingPositionOnNextLoad(null);
                activeReload = null;
            });
        await activeReload;
        return account === getCurrentUserHandle() && matchesCurrentWorkflowLocator(locator);
    } catch {
        return false;
    }
}

async function readbackReceipt(key, name, shared, id) {
    const { options } = shared;
    const { locator, account } = options;
    for (let attempt = 0; attempt < 12; attempt += 1) {
        if (account !== getCurrentUserHandle()) {
            shared.settled = true;
            settleFinished(key, null);
            return null;
        }
        const controller = new AbortController();
        shared.controller = controller;
        const timeout = setTimeout(() => controller.abort(new DOMException('Reply readback timed out.', 'TimeoutError')), 10000);
        let receipt;
        try {
            receipt = await readReceipt(key, account, controller.signal);
            if (receipt.accepted && receipt.state !== 'closed') {
                await withAbortSignal(
                    new Promise(resolve => setTimeout(resolve, Math.min(2000, 250 * (attempt + 1)))),
                    controller.signal,
                );
                continue;
            }
            if (!receipt.accepted) {
                shared.settled = true;
                settleFinished(key, null);
                return null;
            }
            // Returning to a tab must not clear an editor that is saving or generating.
            // The active job's own observer still adopts its newly completed reply.
            if (account !== getCurrentUserHandle()) {
                settleFinished(key, null);
                return null;
            }
            if (options.passive && (busyName || isGenerating() || isChatSaving)) return null;
            if (matchesCurrentWorkflowLocator(locator) && !adopted.has(id)) {
                if (activeReload) {
                    // A different workflow owns that read. Recheck this receipt and
                    // locator afterwards rather than adopting its unrelated result.
                    await withAbortSignal(activeReload, controller.signal);
                    continue;
                }
                activeReload = Promise.resolve()
                    .then(() => {
                        keepChatReadingPositionOnNextLoad(finishedReplyReadingAnchor(receipt));
                        return refreshCurrentChatFromSaved({ signal: controller.signal });
                    })
                    .finally(() => {
                        keepChatReadingPositionOnNextLoad(null);
                        activeReload = null;
                    });
                await activeReload;
                controller.signal.throwIfAborted();
                if (account === getCurrentUserHandle() && matchesCurrentWorkflowLocator(locator)) adopted.set(id, receipt);
            }
            if (adopted.has(id)) warnAgentFailure(receipt, id, options);
            shared.settled = true;
            forgetPendingKeptReply(key, account);
            announce({ key, name, state: receipt.state, result: receipt.result ?? null, jobId: receipt.jobId });
            settleFinished(key, receipt);
            return receipt;
        } catch (error) {
            if (error === RECONNECT_REASON || controller.signal.reason === RECONNECT_REASON) {
                attempt = -1;
                continue;
            }
            const awaitingAdoption = receipt?.state === 'closed' && !options.passive && matchesCurrentWorkflowLocator(locator);
            if (account !== getCurrentUserHandle() || !awaitingAdoption && (attempt === 11 || error.status >= 400 && error.status < 500)) {
                shared.settled = true;
                settleFinished(key, null);
                throw error;
            }
            // Keep the current reply visible while a transient read or pending save
            // prevents adoption. Only displaying the saved result completes readback.
            await withAbortSignal(new Promise(resolve => setTimeout(resolve, Math.min(2000, 250 * (attempt + 1)))), controller.signal).catch(() => {});
            if (awaitingAdoption) attempt = Math.min(attempt, 10);
        } finally {
            clearTimeout(timeout);
            if (shared.controller === controller) shared.controller = null;
        }
    }
    shared.settled = true;
    settleFinished(key, null);
    return null;
}

const KEEP_AS_CONTINUATION = new Set(['roleplay.continue', 'story.passage']);

// Neconyan: the server left out the prefill because the model cannot accept one.
const announcedPrefillSkips = new Set();

/** Say once that a server reply was written without its prefill. The saved message carries the fact. */
function announceSkippedAssistantPrefill(message) {
    if (!message?.extra?.assistant_prefill_skipped) return;
    const key = String(message.gen_started || message.send_date || '');
    if (announcedPrefillSkips.has(key)) return;
    if (key) announcedPrefillSkips.add(key);
    if (announcedPrefillSkips.size > 200) announcedPrefillSkips.delete(announcedPrefillSkips.values().next().value);
    void import('../openai.js').then(({ showAssistantPrefillSkippedToast }) => showAssistantPrefillSkippedToast()).catch(() => {});
}

function keptReplyMessage(reply, mes, group) {
    announceSkippedAssistantPrefill(reply);
    return { name: reply.name, is_user: false, is_system: false, mes, send_date: reply.send_date,
        gen_started: reply.gen_started, gen_finished: reply.gen_finished, extra: structuredClone(reply.extra ?? {}),
        ...(group && reply.avatar ? { original_avatar: reply.avatar, force_avatar: getThumbnailUrl('avatar', reply.avatar) } : {}) };
}

function addKeptSwipe(message, kept) {
    syncMesToSwipe(chat.indexOf(message));
    const swipes = Array.isArray(message.swipes) && message.swipes.length ? message.swipes : [message.mes];
    const info = Array.isArray(message.swipe_info) ? message.swipe_info : [];
    while (info.length < swipes.length) {
        info.push(info.length === Number(message.swipe_id ?? 0)
            ? { send_date: message.send_date, gen_started: message.gen_started, gen_finished: message.gen_finished, extra: structuredClone(message.extra ?? {}) }
            : { extra: {} });
    }
    swipes.push(kept.mes);
    info.push({ send_date: kept.send_date, gen_started: kept.gen_started, gen_finished: kept.gen_finished, extra: structuredClone(kept.extra) });
    Object.assign(message, { swipes, swipe_info: info, swipe_id: swipes.length - 1, mes: kept.mes,
        send_date: kept.send_date, gen_started: kept.gen_started, gen_finished: kept.gen_finished, extra: kept.extra });
}

/**
 * A reply the user stopped, or the server cancelled or could not write because the
 * chat changed while it was written, stays in the chat instead of vanishing with
 * its preview. A swipe, correction or regeneration keeps the original message and
 * adds the reply as a new swipe; a continuation extends its message; anything else
 * becomes a new message. A reply the saved chat already holds is not added twice.
 */
async function keepUnsavedReply(reply, { name, messageIndex, locator, account, isCurrent }) {
    if (!isCurrent()) return false;
    try {
        await refreshCurrentChatFromSaved();
    } catch {
        // Keep the reply in the chat this page shows; the save below reconciles it.
    }
    if (!isCurrent()) return false;
    const holds = text => chat.some(message => message && !message.is_user
        && (message.mes === text || (Array.isArray(message.swipes) && message.swipes.includes(text))));
    // A server that kept a longer tail than the last preview frame must keep
    // that tail. Only the target message (or the final model message) is
    // compared by prefix, so unrelated prose that merely starts the same way
    // is never suppressed.
    const heldLonger = (value, text) => typeof value === 'string' && value.length > text.length && value.startsWith(text);
    const holdsLongerAtTarget = (message, text) => Boolean(message)
        && (heldLonger(message.mes, text) || (Array.isArray(message.swipes) && message.swipes.some(value => heldLonger(value, text))));
    const sameGeneration = message => Boolean(message)
        && typeof message.gen_started === 'string' && message.gen_started === reply.gen_started;
    const anchor = Number.isSafeInteger(messageIndex) ? chat[messageIndex] : null;
    const answersModel = anchor && anchor.is_user !== true && anchor.is_system !== true;
    const lastModel = [...chat].reverse().find(message => message && message.is_user !== true && message.is_system !== true);
    let keptIndex = null;
    try {
        if (KEEP_AS_CONTINUATION.has(name) && anchor) {
            const base = String(anchor.mes ?? '');
            const expected = reply.text.startsWith(base) ? reply.text : base + reply.text;
            const generated = expected.slice(base.length);
            if (anchor.mes === expected || holds(reply.text) || heldLonger(anchor.mes, expected)) return false;
            if (!generated) return false;
            if (anchor.mes.startsWith(base) && anchor.mes.length > base.length) {
                const tail = anchor.mes.slice(base.length);
                // The saved message already holds this continuation (or more).
                if (tail.startsWith(generated) || generated.startsWith(tail) && tail.length >= generated.length) return false;
                if (generated.startsWith(tail)) {
                    // A shorter saved prefix: extend it to the longer generated
                    // continuation without touching its other fields.
                    anchor.mes = expected;
                } else {
                    // The user wrote a different continuation while this reply
                    // was finishing. Keep their edit and add the new text beside it.
                    const message = keptReplyMessage(reply, reply.text, false);
                    chat.push(message);
                    addOneMessage(message);
                    await saveChatConditional({ account });
                    return { messageIndex: chat.length - 1 };
                }
            } else if (anchor.mes !== base) {
                const message = keptReplyMessage(reply, reply.text, false);
                chat.push(message);
                addOneMessage(message);
                await saveChatConditional({ account });
                return { messageIndex: chat.length - 1 };
            } else {
                anchor.mes = expected;
            }
            if (reply.extra?.inChatAgents) {
                anchor.extra ??= {};
                anchor.extra.inChatAgents = structuredClone(reply.extra.inChatAgents);
            }
            if (Array.isArray(reply.extra?.inChatAgentTransformHistory)) {
                anchor.extra ??= {};
                anchor.extra.inChatAgentTransformHistory = structuredClone(reply.extra.inChatAgentTransformHistory);
            }
            if (Array.isArray(reply.extra?.inChatAgentPreGenerationInterceptHistory)) {
                anchor.extra ??= {};
                anchor.extra.inChatAgentPreGenerationInterceptHistory = structuredClone(reply.extra.inChatAgentPreGenerationInterceptHistory);
            }
            if (anchor.extra) delete anchor.extra.display_text;
            syncMesToSwipe(messageIndex);
            keptIndex = messageIndex;
            await updateMessageBlock(messageIndex, anchor);
        } else if (holds(reply.text)) {
            return false;
        } else if (ROLEPLAY_WORKFLOW_ANCHORS[name] && ROLEPLAY_WORKFLOW_ANCHORS[name] !== 'end' && answersModel) {
            if (holdsLongerAtTarget(anchor, reply.text)) return false;
            addKeptSwipe(anchor, keptReplyMessage(reply, reply.text, false));
            keptIndex = messageIndex;
            await updateMessageBlock(messageIndex, anchor);
            refreshSwipeButtons(true);
        } else if (holdsLongerAtTarget(lastModel, reply.text) && sameGeneration(lastModel)) {
            return false;
        } else {
            const message = keptReplyMessage(reply, reply.text, Boolean(locator?.group));
            chat.push(message);
            keptIndex = chat.length - 1;
            addOneMessage(message);
        }
    } catch (error) {
        console.warn('The stopped Roleplay reply could not be shown in the chat.', error);
    }
    await saveChatConditional({ account });
    return { messageIndex: keptIndex };
}

/** Watch an accepted root job and read its receipt back once it settles. */
export function observeRoleplayWorkflowJob(jobId, { key, name, locator, messageIndex = finalModelMessageIndex(), account = getCurrentUserHandle(), capabilities = null, capabilityPromise = null }) {
    if (!jobId || observed.has(jobId)) return;
    const isCurrent = () => account === getCurrentUserHandle() && matchesCurrentWorkflowLocator(locator);
    const restore = beginRoleplayReplacement(name, messageIndex, isCurrent);
    let stopPreview = () => {};
    let ended = false;
    let memoryWaitFailure = null;
    let terminalFailure = null;
    if (capabilities) rememberReplyCapability(key, account, capabilities);
    let keeperCapable = Boolean(capabilities?.keptReply ?? knownReplyCapability(key, account)?.keptReply);
    const onTerminal = value => {
        if (ended) return;
        if (value.state !== 'completed') {
            const message = typeof value.error === 'string' ? value.error : value.error?.message;
            if (String(value.error?.code || '').startsWith('MEWMORY_WAIT_')) {
                memoryWaitFailure = { state: value.state, error: message || 'Stopped waiting for memory.', mewmoryWait: true };
            }
            // The origin is the workflow's own chat and account, as given when it was accepted or found in the job record.
            if (isImageInputIssue(value.error)) globalThis.dispatchEvent(new CustomEvent(IMAGE_REFUSED_EVENT, { detail: imageInputIssueDetail(value.error, roleplayImageOrigin(locator, account)) }));
            else if (value.error?.code === 'GENERATION_BLOCKED') globalThis.toastr?.warning?.(generationBlockedNotice(false, value.error.generationOutcome));
            else if (message) {
                // Whether this failure was saved by the server keeper is decided
                // from its receipt in onStop. Show the notice only after that read,
                // so a kept reply is never reported as lost.
                terminalFailure = { error: value.error, state: value.state };
            }
            stop(value.state);
        } else {
            if (value.result?.result?.generationOutcome || value.result?.generationOutcome) globalThis.toastr?.warning?.(generationBlockedNotice(true, value.result?.result?.generationOutcome ?? value.result?.generationOutcome));
            stop('done');
        }
    };
    const stop = observeJob(jobId, {
        account,
        onSnapshot: async root => {
            // The ordinary poll can finish before the preview stream. A failed
            // job has no completed write to wait for, so release Send immediately.
            if (TERMINAL.has(root.state)) { onTerminal(root); return; }
            if (root.state !== 'waiting' || !root.children?.length) return;
            const jobs = new Map((await listJobs({ account })).map(job => [job.id, job]));
            const pending = [root];
            const seen = new Set();
            const { serviceVectorBrowserWork } = await import('../extensions/vectors/native.js');
            for (const job of pending) {
                if (seen.has(job.id)) continue;
                seen.add(job.id);
                if (job.type === 'operations.vectors') await serviceVectorBrowserWork(job);
                for (const id of job.children ?? []) {
                    const child = jobs.get(id);
                    if (child?.parentId === job.id && child.owner === account) pending.push(child);
                }
            }
        },
        onStop: async (reason) => {
            ended = true;
            const cancelled = reason === 'cancelled' || terminalFailure?.state === 'cancelled';
            const showTerminalFailure = async ({ kept = false, messageIndex = null } = {}) => {
                if (!terminalFailure || cancelled) return;
                await showStoppedReplyNotice(terminalFailure, { kept, messageIndex, account, locator });
            };
            if (memoryWaitFailure) {
                void showTerminalFailure();
                stopPreview();
                restore();
                announce({ key, name, state: reason, result: null, jobId });
                settleFinished(key, memoryWaitFailure);
                observed.delete(jobId);
                syncJobControls();
                return;
            }
            const receipt = reason !== 'done' && reason !== 'stopped' ? await readTerminalReceipt(key, account) : null;
            if (reason !== 'done' && reason !== 'stopped' && !(reason === 'missing' && receipt?.state === 'closed')) {
                rememberReplyCapability(key, account, receipt?.capabilities);
                keeperCapable = keeperCapable || Boolean(receipt?.capabilities?.keptReply
                    ?? knownReplyCapability(key, account)?.keptReply);
                // The reattach probe runs while the preview streams. Only wait
                // for it at a terminal decision when no receipt answered.
                if (!keeperCapable && capabilityPromise) {
                    const learned = await capabilityPromise.catch(() => null);
                    keeperCapable = Boolean(learned?.keptReply ?? knownReplyCapability(key, account)?.keptReply);
                }
                // A restart interruption is retryable, so the server deliberately
                // keeps the reply in job history instead of writing it. The open
                // page keeps its preview only when the receipt proves no normal
                // publication started and no keeper text exists.
                const restartFallback = reason === 'interrupted' && receipt?.publication === 'none'
                    && !receipt.keptReply && !receipt.keptReplyPending;
                if (keeperCapable && !restartFallback) {
                    const hadText = stopPreview.hasText?.() === true;
                    const kept = receipt?.keptReply ?? null;
                    // The server is the single writer for a stopped reply. It has
                    // already captured the longest text; never save this page's
                    // possibly stale preview beside it.
                    stopPreview.freeze?.();
                    const nothingToShow = Boolean(receipt) && !receipt.keptReplyPending && kept?.state !== 'done'
                        && !hadText && (receipt.publication ?? 'none') === 'none';
                    const visible = document.visibilityState !== 'hidden';
                    const waitingForKeeper = receipt?.keptReplyPending === true;
                    const reloaded = !nothingToShow && visible && !waitingForKeeper
                        ? await reloadKeptReplyChat(receipt, locator, account) : nothingToShow;
                    const cleanup = () => { stopPreview(); restore(); };
                    const defer = waitingForKeeper || !nothingToShow && !reloaded || !visible && terminalFailure && !cancelled;
                    if (defer) rememberPendingKeptReply(key, receipt, locator, account, terminalFailure, cleanup, nothingToShow);
                    else cleanup();
                    // Show the notice only where the user can act on it. A
                    // hidden or departed page defers it to the visible reload.
                    const showNow = visible && !waitingForKeeper && (nothingToShow || reloaded);
                    if (showNow && kept?.state === 'failed') {
                        const notice = roleplayKeptReplyNotice({ state: terminalFailure?.state ?? reason, error: kept.error });
                        globalThis.toastr?.error?.(notice.message, notice.title);
                    } else if (showNow && kept?.state === 'done') {
                        // A real interruption reason still matters; never let a
                        // truncated kept reply look like a clean success.
                        void showTerminalFailure({ kept: true, messageIndex: kept.messageIndex });
                    } else if (showNow && (!receipt || (!kept && !receipt.keptReplyPending))) {
                        void showTerminalFailure();
                    }
                    announce({ key, name, state: reason, result: receipt?.result ?? null, jobId,
                        keptReply: kept });
                    settleFinished(key, memoryWaitFailure);
                    observed.delete(jobId);
                    syncJobControls();
                    return;
                }
                const reply = TERMINAL.has(reason) ? stopPreview.reply?.() : null;
                stopPreview();
                restore();
                const keptByPage = reply ? await keepUnsavedReply(reply, { name, messageIndex, locator, account, isCurrent }) : null;
                void showTerminalFailure({ kept: Boolean(keptByPage), messageIndex: keptByPage?.messageIndex ?? null });
                announce({ key, name, state: reason, result: null, jobId });
                // A refused or lost job must not leave a caller waiting for a write
                // that will never arrive.
                settleFinished(key, memoryWaitFailure);
                observed.delete(jobId);
                syncJobControls();
                return;
            }
            stopPreview.freeze?.();
            try {
                await readback(key, name, { locator, account });
                // The saved reply is the record of a skipped prefill; only the chat being shown says so.
                if (account === getCurrentUserHandle()) announceSkippedAssistantPrefill([...chat].reverse().find(message => message && !message.is_user && !message.is_system));
            } catch {
                // The receipt is permanent; the next resume reads it back.
                settleFinished(key, null);
            } finally {
                stopPreview();
                restore();
                observed.delete(jobId);
                syncJobControls();
            }
        },
    });
    const entry = { account, stop, onTerminal, isCurrent, stage: null };
    observed.set(jobId, entry);
    syncJobControls();
    void import('./roleplay-preview.js').then(({ observeRoleplayPreview }) => {
        if (ended) return;
        stopPreview = observeRoleplayPreview(jobId, { account, name, messageIndex,
            isCurrent,
            onTerminal,
            onSpeakerChange: name === 'group.reply' ? signal => {
                signal.throwIfAborted();
                if (isCurrent()) return refreshCurrentChatFromSaved({ signal });
            } : undefined,
            // Companions write notes after the reply is shown; their run swaps Stop for the Agents stop.
            onStage: stage => {
                entry.stage = stage;
                if (observed.get(jobId) === entry) syncJobControls();
            },
        });
    }).catch(() => {});
}

/**
 * Settings the page has changed but not yet saved (a delayed save is still waiting)
 * are saved now, so the server reads the settings the user sees and a delayed save
 * landing after acceptance cannot change what the accepted reply was bound to.
 * While the page is still loading its settings, or another save is in flight, the
 * proof is unreadable, so the save is tried again for a bounded time before refusing.
 * A new account's one-time setup (the Agents' first start, Dialogue Colors' trim rules)
 * changes settings a few seconds after the page opens, so it is waited for first.
 */
async function acknowledgedSettingsRevision({ force = false } = {}) {
    await waitForSettingsSetup();
    let failure = null;
    for (let attempt = 1; attempt <= SETTINGS_PROOF_ATTEMPTS; attempt++) {
        try {
            if (await saveSettings(0, { returnResult: true, force })) {
                return getActiveGenerationAcknowledgement().settingsRevision;
            }
        } catch (error) {
            failure = error;
        }
        await new Promise(resolve => setTimeout(resolve, Math.min(1500, 250 * attempt)));
    }
    throw failure ?? new Error('Save the active connection settings before generating a reply.');
}

/**
 * A Story passage or swipe can use a saved connection, or a per-request
 * temperature on the active connection. A bare preset or role is dropped.
 * The server reads the profile without changing anything the page has selected.
 * A role's temperature travels only as a finite number from 0 to 2; anything else
 * keeps the profile's own temperature.
 */
export function storyConnectionFields(name, { connectionProfileId, presetName, connectionRole, temperature } = {}) {
    if (name !== 'story.passage' && name !== 'story.swipe') return {};
    const profileId = typeof connectionProfileId === 'string' ? connectionProfileId.trim() : '';
    const preset = typeof presetName === 'string' ? presetName.trim() : '';
    const role = typeof connectionRole === 'string' ? connectionRole.trim() : '';
    const roleTemperature = typeof temperature === 'number' && Number.isFinite(temperature) && temperature >= 0 && temperature <= 2
        ? temperature : null;
    if (!profileId) return roleTemperature === null ? {} : { temperature: roleTemperature };
    return {
        connectionProfileId: profileId,
        ...(preset ? { presetName: preset } : {}),
        ...(role ? { connectionRole: role } : {}),
        ...(roleTemperature !== null ? { temperature: roleTemperature } : {}),
    };
}

/**
 * Submit one named workflow. The chat is saved first, so the message the user is
 * looking at is the message the server anchors its write to, and an uncertain
 * response keeps the whole payload so an identical retry cannot duplicate it.
 */
export async function submitRoleplayWorkflow({ name, intent: named = {}, page = [], messageIndex = null, maxTokens = 0, account = getCurrentUserHandle(), mewmoryCatchUpOverride, connectionProfileId = null, presetName = null, connectionRole = null, temperature = null, validateStoryRoute = null, getStoryControls = null }) {
    validateStoryRoute?.();
    if (validateStoryRoute && connectionProfileId && name !== 'story.passage' && name !== 'story.swipe') throw new Error('The selected connection requires a Story passage.');
    const intent = Array.isArray(page) && page.length ? { ...named, page } : named;
    const anchorKind = ROLEPLAY_WORKFLOW_ANCHORS[name];
    if (!anchorKind) throw new Error(`Unknown named Roleplay workflow: ${name}`);
    const locator = currentLocator();
    if (!locator) throw new Error('Open a saved Roleplay chat before generating.');
    const chosen = anchorKind === 'chosen';
    const anchorIndex = messageIndex !== null ? messageIndex
        : anchorKind === 'end' ? chat.length - 1
            : anchorKind === 'block' ? finalBlockMessageIndex() : finalModelMessageIndex();
    if (!Number.isSafeInteger(anchorIndex) || anchorIndex < 0) throw new Error('The saved Roleplay chat has no message to answer.');
    const connection = storyConnectionFields(name, { connectionProfileId, presetName, connectionRole, temperature });
    if (getStoryControls && connection.connectionProfileId) {
        connection.storyControls = await getStoryControls();
        validateStoryRoute?.();
    }
    const restore = beginRoleplayReplacement(name, anchorIndex,
        () => account === getCurrentUserHandle() && matchesCurrentWorkflowLocator(locator));
    try {
        const accepted = await submitRoleplayWorkflowRequest({ name, intent, locator, anchorIndex, chosen, maxTokens, account, mewmoryCatchUpOverride, connection, validateStoryRoute });
        void accepted.finished.then(restore);
        return accepted;
    } catch (error) {
        restore();
        throw error;
    }
}

// The preview card waits for this module, so fetch it while the chat is still saving.
function preloadRoleplayPreview() {
    void import('./roleplay-preview.js').catch(() => {});
}

function replyAcknowledgement(account, settingsRevision, connection = {}) {
    const samplerEvidence = connection.connectionProfileId ? null : getActiveNanoGptSamplerEvidence();
    return { account, settingsRevision, ...(samplerEvidence ? { samplerEvidence } : {}) };
}

async function submitRoleplayWorkflowRequest({ name, intent, locator, anchorIndex, chosen, maxTokens, account, mewmoryCatchUpOverride, connection = {}, validateStoryRoute = null }) {
    preloadRoleplayPreview();
    const stamp = roleplayAccountStamp().account;
    const signature = JSON.stringify([account, name, intent, anchorIndex, chosen, maxTokens, locator, stamp, mewmoryCatchUpOverride, connection]);
    const known = pending.get(account);
    let payload = known?.signature === signature ? known.payload : null;
    let bundle;
    if (!payload) {
        const browserMacros = captureBrowserMacros();
        const bundledMacros = await captureBundledMacros();
        validateStoryRoute?.();
        bundle = { browserMacros, bundledMacros, messageRevision: messageRevisionAt(anchorIndex, name) };
    }
    validateStoryRoute?.();
    await saveChatConditional({ throwOnError: true, account, skipUnchanged: true });
    validateStoryRoute?.();
    if (!payload) {
        // Chat-save listeners or concurrent settings saves may land during the chat write,
        // so confirm the settings proof afterwards immediately before dispatching.
        const settingsRevision = await acknowledgedSettingsRevision();
        validateStoryRoute?.();
        payload = {
            key: createKey(name), name, intent, ...connection, bundledMacros: bundle.bundledMacros,
            ...(bundle.browserMacros.length ? { browserMacros: bundle.browserMacros } : {}),
            source: { locator }, anchor: { messageIndex: anchorIndex, chosen }, messageRevision: bundle.messageRevision,
            account: stamp, acknowledgement: replyAcknowledgement(account, settingsRevision, connection),
            ...(mewmoryCatchUpOverride ? { mewmoryCatchUpOverride } : {}),
            ...(Number(maxTokens) > 0 ? { maxTokens: Number(maxTokens) } : {}),
        };
    }
    // Register before dispatch so an immediate receipt is observed. Keep the captured
    // key and payload from the first dispatched request if its acknowledgement is lost.
    const finished = awaitFinished(payload.key);
    pending.set(account, { signature, payload });
    let accepted;
    try {
        accepted = await postSubmission(payload, account);
    } catch (error) {
        // A refusal is final. A lost response may already be accepted, so the exact
        // request and its key are kept for the next identical submit.
        if (error.status >= 400 && error.status < 500) {
            if (error.body?.code !== 'roleplay_settings_ack_required') pending.delete(account);
        }
        if (error.body?.code === 'roleplay_settings_ack_required') {
            validateStoryRoute?.();
            const retry = { ...payload, acknowledgement: replyAcknowledgement(account, await acknowledgedSettingsRevision({ force: true }), connection) };
            validateStoryRoute?.();
            pending.set(account, { signature, payload: retry });
            accepted = await postSubmission(retry, account);
        } else {
            throw error;
        }
    }
    pending.delete(account);
    rememberReplyCapability(payload.key, account, accepted?.capabilities);
    logRoleplayAccepted(name);
    if (accepted?.jobId) observeRoleplayWorkflowJob(accepted.jobId, { key: payload.key, name, locator, account,
        messageIndex: anchorIndex, capabilities: accepted.capabilities ?? null });
    if (accepted?.result) void readback(payload.key, name, { locator, account });
    return { ...accepted, key: payload.key, finished };
}

function waitForAgentJob(jobId, account) {
    return new Promise(resolve => {
        let finished = null;
        observeJob(jobId, {
            account,
            onDone: job => { finished = job; },
            onStop: reason => resolve(reason === 'done' ? finished : null),
        });
    });
}

function messageReadingAnchor(messageIndex) {
    const chatNode = globalThis.document?.querySelector?.('#chat');
    const node = chatNode?.querySelector(`.mes[mesid="${messageIndex}"]`);
    if (!node) return null;
    return { messageId: messageIndex, offsetTop: node.getBoundingClientRect().top - chatNode.getBoundingClientRect().top, part: null, fallback: null };
}

function readerReadingAnchor() {
    const chatNode = globalThis.document?.querySelector?.('#chat');
    const anchor = chatNode ? captureVisibleMessageAnchor(chatNode, { inner: true }) : null;
    return anchor ? { ...anchor, part: null, fallback: null } : null;
}

async function adoptSavedAgentResult(locator, account, messageIndex) {
    for (let attempt = 1; attempt <= 12; attempt += 1) {
        if (account !== getCurrentUserHandle() || !matchesCurrentWorkflowLocator(locator)) return false;
        try {
            if (activeReload) {
                await activeReload;
                continue;
            }
            activeReload = Promise.resolve()
                .then(() => {
                    // Hold the row and words the reader is looking at, not the
                    // message the note belongs to, which can sit far above them.
                    keepChatReadingPositionOnNextLoad(readerReadingAnchor() ?? messageReadingAnchor(messageIndex));
                    return refreshCurrentChatFromSaved();
                })
                .finally(() => {
                    keepChatReadingPositionOnNextLoad(null);
                    activeReload = null;
                });
            await activeReload;
            return account === getCurrentUserHandle() && matchesCurrentWorkflowLocator(locator);
        } catch {
            // A save or an open editor holds the chat; the saved result waits for it.
            await new Promise(resolve => setTimeout(resolve, Math.min(2000, 250 * attempt)));
        }
    }
    return false;
}

/**
 * Run one manual Agent action (Run, Rerun, Retry, repair, undo or redo) as a
 * protected server job, so it finishes and saves even if the page closes. The
 * chat is saved first so the server sees the message the user chose, and the
 * finished result is read back into the open chat.
 *
 * Returns null when this chat has no server path (a group chat or an account
 * without protected storage) or the server declines the action before accepting
 * it, so the caller runs it in the page as before. Otherwise resolves with the
 * finished job's state; `current` is false when another chat was opened meanwhile.
 * `onAccepted` receives the job id as soon as the server takes the action, so
 * the page can show it as running and stop single Companions in it.
 */
export async function runRoleplayAgentAction({ mode, agentIds = [], companionId = '', messageIndex, account = getCurrentUserHandle(), onAccepted = null }) {
    if (selected_group || !isNativeRoleplayWorkflowReady() || !chat[messageIndex]) return null;
    const locator = currentLocator();
    let payload;
    let accepted;
    let posted = false;
    try {
        await saveChatConditional({ throwOnError: true, account, skipUnchanged: true });
        payload = {
            key: createKey(`agent-${mode}`),
            mode,
            agentIds: [...agentIds],
            ...(companionId ? { companionId } : {}),
            source: { locator },
            messageIndex,
            messageRevision: messageRevisionAt(messageIndex),
            account: roleplayAccountStamp().account,
            acknowledgement: { account, settingsRevision: await acknowledgedSettingsRevision() },
        };
        posted = true;
        try {
            accepted = await postSubmission(payload, account, '/api/roleplay/agent/submit');
        } catch (error) {
            if (error.body?.code !== 'roleplay_settings_ack_required') throw error;
            payload = { ...payload, acknowledgement: { account, settingsRevision: await acknowledgedSettingsRevision({ force: true }) } };
            accepted = await postSubmission(payload, account, '/api/roleplay/agent/submit');
        }
    } catch (error) {
        // A lost response may already be running on the server, so only a clear
        // refusal hands the action back to the page. The Companion capacity check
        // runs before the job is admitted, so its 507 is a refusal too: a manual run
        // only reserves room for a few Companions, and the page has no such limit.
        const refused = !posted || error?.status >= 400 && error.status < 500
            || error?.body?.code === 'ROLEPLAY_COMPANION_CAPACITY';
        if (error?.message === 'account_changed' || !refused) throw error;
        console.debug('Server Agent action declined; running it in the page.', { mode, reason: error?.body?.code ?? error?.message });
        return null;
    }
    if (accepted?.jobId) {
        try { onAccepted?.(accepted.jobId); } catch (error) { console.warn('Server Agent action listener failed.', error); }
    }
    const job = accepted?.jobId ? await waitForAgentJob(accepted.jobId, account) : null;
    const current = await adoptSavedAgentResult(locator, account, messageIndex);
    const state = job?.state ?? accepted?.state ?? null;
    const error = typeof job?.error === 'string' || job?.error?.message ? shownError(job.error) : '';
    return { state, error, jobId: accepted?.jobId ?? null, current };
}

/**
 * Submit one whole group turn. The page has already chosen the speakers exactly as
 * the group settings say and saved the user's message, so the server receives the
 * saved chat, the chosen speakers in order and the batch id. It then writes every
 * speaker's reply itself, so closing the page does not stop the turn. The call
 * resolves once the durable write has been read back; stopping cancels the job.
 */
export async function submitRoleplayGroupTurn({ groupId, forcedAvatars, generationId, directorReason = '', signal = null, account = getCurrentUserHandle() }) {
    const chatName = String(getCurrentChatId() || '').replace(/\.jsonl$/, '');
    if (!chatName || !groupId) throw new Error(uiText('Open a saved group chat before generating.'));
    preloadRoleplayPreview();
    const locator = { chat: chatName, group: true, groupId: String(groupId) };
    // Captured once, so the settings-proof retry replays the same instruction.
    const bundledMacros = await captureBundledMacros();
    const browserMacros = captureBrowserMacros();
    const stamp = roleplayAccountStamp().account;
    const payload = {
        key: createKey('group.reply'),
        source: { locator },
        messageCount: chat.length,
        forcedAvatars,
        generationId,
        ...(directorReason ? { directorReason } : {}),
        bundledMacros,
        ...(browserMacros.length ? { browserMacros } : {}),
        account: stamp,
    };
    await saveChatConditional({ throwOnError: true, account, skipUnchanged: true });
    // Chat-save listeners may change settings, so confirm them after that write.
    payload.acknowledgement = replyAcknowledgement(account, await acknowledgedSettingsRevision());
    let accepted;
    try {
        signal?.throwIfAborted();
        accepted = await postSubmission({ ...payload, name: 'group.reply' }, account, '/api/roleplay/group/submit');
    } catch (error) {
        // This refusal happens before admission. An uncertain outcome must not be repeated.
        if (error.status !== 409 || error.body?.code !== 'roleplay_settings_ack_required') throw error;
        signal?.throwIfAborted();
        payload.acknowledgement = replyAcknowledgement(account, await acknowledgedSettingsRevision({ force: true }));
        signal?.throwIfAborted();
        accepted = await postSubmission({ ...payload, name: 'group.reply' }, account, '/api/roleplay/group/submit');
    }
    const finished = awaitFinished(payload.key);
    rememberReplyCapability(payload.key, account, accepted?.capabilities);
    logRoleplayAccepted('group.reply');
    const onAbort = () => {
        if (account !== getCurrentUserHandle() || !matchesCurrentWorkflowLocator(locator)) return;
        if (accepted?.jobId) requestRoleplayStop(accepted.jobId, account);
    };
    let detach = () => {};
    let leftChat = false;
    const detached = new Promise(resolve => { detach = resolve; });
    const onChatChanged = () => {
        if (account !== getCurrentUserHandle() || matchesCurrentWorkflowLocator(locator)) return;
        leftChat = true;
        signal?.removeEventListener('abort', onAbort);
        detach();
    };
    eventSource.on(event_types.CHAT_CHANGED, onChatChanged);
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
    try {
        if (accepted?.jobId) observeRoleplayWorkflowJob(accepted.jobId, { key: payload.key, name: 'group.reply', locator, account,
            capabilities: accepted.capabilities ?? null });
        else void readback(payload.key, 'group.reply', { locator, account });
        const receipt = await Promise.race([finished, detached.then(() => null)]);
        if (leftChat && receipt === null) {
            return { native: true, name: 'group.reply', key: payload.key, jobId: accepted?.jobId ?? null,
                state: 'detached', result: null, detached: true };
        }
        return receipt;
    } finally {
        eventSource.removeListener(event_types.CHAT_CHANGED, onChatChanged);
        signal?.removeEventListener('abort', onAbort);
    }
}

/**
 * The generation funnel for a migrated Roleplay control. The host has already
 * decided that this call site can be served faithfully and has saved the user's own
 * message, so this submits the named workflow, marks the host busy exactly as a
 * browser generation would be, and stops the accepted job when the user stops. The
 * call resolves once the durable write has been read back, so a caller that records
 * facts from the saved result sees them already.
 *
 * A refusal is final: falling through to the browser path would be the duplicate
 * paid call this migration must never make, so a refused call still returns a
 * result and the host never generates a second time.
 */
export async function runNativeRoleplayGeneration(type, { committed = false, page = null, maxOutputTokens = 0, signal = null, skipNativeRoleplay = false, mewmoryCatchUpOverride, connectionProfileId = null, presetName = null, connectionRole = null, temperature = null, validateStoryRoute = null, storySwipe = false, getStoryControls = null } = {}) {
    validateStoryRoute?.();
    const refuse = () => {
        globalThis.toastr?.error?.('A Roleplay workflow is already running.', 'Nothing was generated');
        return { native: true, name: null, key: null, jobId: null, state: 'refused', result: null, refused: true };
    };
    if (skipNativeRoleplay || !willRunNativeRoleplayWorkflow(type, { skipNativeRoleplay })) return null;
    if (busyName) {
        logRoleplayRefusal({ type, reason: 'busy' });
        return committed ? refuse() : null;
    }
    const name = roleplayWorkflowNameFor(type, { storySwipe });
    if (validateStoryRoute && connectionProfileId && name !== 'story.passage' && name !== 'story.swipe') throw new Error('The selected connection requires a Story passage.');
    if (!name) return null;
    if (!isNativeRoleplayWorkflowReady()) {
        logRoleplayRefusal({ type, reason: 'not-ready' });
        if (!committed) return null;
        globalThis.toastr?.error?.('Open a saved Roleplay chat before generating.', 'Nothing was generated');
        return { native: true, name, key: null, jobId: null, state: 'refused', result: null, refused: true };
    }
    // The host captured the page prompts before it committed to this path; a call
    // without them captures now and keeps the browser path when one cannot travel.
    const prompts = Array.isArray(page) ? page : await capturePagePrompts(name);
    if (!prompts) {
        if (!committed) return null;
        globalThis.toastr?.error?.('A page prompt addition cannot run on the server.', 'Nothing was generated');
        return { native: true, name, key: null, jobId: null, state: 'refused', result: null, refused: true };
    }
    busyName = name;
    deactivateSendButtons();
    const originLocator = currentLocator();
    const originAccount = getCurrentUserHandle();
    let stopRequested = false;
    let detach = () => {};
    let leftChat = false;
    const onStop = () => {
        stopRequested = true;
        const jobId = currentJobId;
        currentJobId = null;
        // Navigation can abort the browser call without a Stop press. Leave
        // the server job running and let the next visit read its receipt.
        if (originAccount !== getCurrentUserHandle() || !matchesCurrentWorkflowLocator(originLocator)) {
            leftChat = true;
            detach();
            return;
        }
        if (jobId) requestRoleplayStop(jobId, originAccount);
    };
    try {
        let override = mewmoryCatchUpOverride;
        let firstAttempt = true;
        for (;;) {
            validateStoryRoute?.();
            if (connectionProfileId && roleplayWorkflowNameFor(type, { storySwipe }) !== name) throw new Error('The Story workflow changed.');
            stopRequested = false;
            leftChat = false;
            const detached = new Promise(resolve => { detach = resolve; });
            // Navigation is not Stop. Detach this page so opening another chat
            // cannot become a server cancellation; the accepted job keeps
            // streaming and the next visit reads its receipt.
            const onChatChanged = () => {
                if (originAccount !== getCurrentUserHandle() || matchesCurrentWorkflowLocator(originLocator)) return;
                leftChat = true;
                eventSource.removeListener(event_types.GENERATION_STOPPED, onStop);
                signal?.removeEventListener?.('abort', onStop);
                detach();
            };
            eventSource.on(event_types.CHAT_CHANGED, onChatChanged);
            eventSource.on(event_types.GENERATION_STOPPED, onStop);
            if (signal && !signal.aborted) signal.addEventListener('abort', onStop, { once: true });
            else if (signal?.aborted && firstAttempt) stopRequested = true;
            let accepted;
            let receipt;
            try {
                accepted = await submitRoleplayWorkflow({ name, intent: workflowIntent(name), page: prompts,
                    maxTokens: Number(maxOutputTokens) > 0 ? Number(maxOutputTokens) : 0, mewmoryCatchUpOverride: override,
                    connectionProfileId, presetName, connectionRole, temperature, validateStoryRoute, getStoryControls });
                currentJobId = accepted.jobId ?? null;
                if (stopRequested) onStop();
                firstAttempt = false;
                receipt = await Promise.race([accepted.finished, detached.then(() => null)]);
                if (leftChat && receipt === null) {
                    currentJobId = null;
                    return { native: true, name, key: accepted.key ?? null, jobId: accepted.jobId ?? null,
                        state: 'detached', result: null, detached: true, created: accepted.created !== false };
                }
            } finally {
                eventSource.removeListener(event_types.CHAT_CHANGED, onChatChanged);
                signal?.removeEventListener?.('abort', onStop);
                eventSource.removeListener(event_types.GENERATION_STOPPED, onStop);
            }
            if (!receipt?.mewmoryWait) return { native: true, name, key: accepted.key ?? null, jobId: accepted.jobId ?? null,
                state: receipt?.state ?? null, result: receipt?.result ?? null, created: accepted.created !== false };
            currentJobId = null;
            if (originAccount !== getCurrentUserHandle() || !matchesCurrentWorkflowLocator(originLocator)) {
                return { native: true, name, state: receipt.state, result: null };
            }
            const savedChat = JSON.stringify(chat);
            const integrity = chat_metadata.integrity;
            const message = document.createElement('p');
            const [reason, advice] = [document.createElement('span'), document.createElement('span')];
            reason.textContent = mewmoryReason(receipt.error);
            advice.textContent = t`Your message is saved. Retry this reply when memory is ready, or reply now with extra original messages.`;
            message.append(reason, ' ', advice);
            const choice = await callGenericPopup(message, POPUP_TYPE.CONFIRM, null, { okButton: 'Retry reply', cancelButton: 'Cancel',
                customButtons: [{ text: 'Reply now', result: POPUP_RESULT.CUSTOM1 }] });
            if (choice !== POPUP_RESULT.AFFIRMATIVE && choice !== POPUP_RESULT.CUSTOM1) return { native: true, name, state: receipt.state, result: null };
            if (originAccount !== getCurrentUserHandle() || !matchesCurrentWorkflowLocator(originLocator)
                || chat_metadata.integrity !== integrity || JSON.stringify(chat) !== savedChat) {
                throw new Error('The chat changed. Open the saved message and retry the reply.');
            }
            override = choice === POPUP_RESULT.CUSTOM1 ? 'reply' : undefined;
        }
    } catch (error) {
        console.warn('Roleplay reply could not be started:', error);
        // An image refusal has already raised its own notice (postSubmission), so it gets no second, generic toast.
        if (!isImageInputIssue(error)) {
            // A request Neconyan could not confirm is not a refusal: the server may be writing the reply.
            const unconfirmed = isUnconfirmedSubmission(error);
            const notice = roleplayReplyNotice(error?.message ? error : 'The reply could not be started.', unconfirmed ? 'unconfirmed' : 'refused');
            if (needsTransferredDataRepair(notice)) showRoleplayRecoveryToast(notice.message, notice.title);
            else globalThis.toastr?.error?.(notice.message, notice.title);
        }
        return { native: true, name, key: null, jobId: null, state: isUnconfirmedSubmission(error) ? 'unconfirmed' : 'refused', result: null, refused: true };
    } finally {
        busyName = null;
        currentJobId = null;
        signal?.removeEventListener?.('abort', onStop);
        activateSendButtons();
    }
}

/** Reattach to accepted workflows and read finished ones back, without submitting again. */
export async function resumeNativeRoleplayWorkflowObservation({ reconnect = false, attachOnly = false } = {}) {
    void flushPendingKeptReply();
    const account = getCurrentUserHandle();
    for (const entry of [...observed.values()]) {
        if (entry.account !== account) entry.stop();
    }
    syncJobControls();
    const reconnected = new Set();
    if (reconnect) {
        for (const entry of reading.values()) {
            if (entry.options.account === account) {
                reconnected.add(entry.promise);
                if (!activeDiscovery || activeDiscovery.account !== account || !activeDiscovery.reconnected) {
                    reconnectReading(entry);
                }
            }
        }
        if (activeDiscovery && activeDiscovery.account === account) {
            if (!activeDiscovery.reconnected) activeDiscovery.controller?.abort(RECONNECT_REASON);
            activeDiscovery.reconnected = true;
            for (const promise of reconnected) activeDiscovery.reconnectedPromises.add(promise);
        }
    }
    if (activeDiscovery && activeDiscovery.account === account) {
        if (!attachOnly) activeDiscovery.attachOnly = false;
        return activeDiscovery.promise;
    }
    const cycle = { account, reconnected: Boolean(reconnect), attachOnly: Boolean(attachOnly), reconnectedPromises: reconnected, promise: null, controller: null };
    cycle.promise = (async () => {
        let jobs = [];
        try {
            for (;;) {
                const controller = new AbortController();
                cycle.controller = controller;
                const timeout = setTimeout(() => controller.abort(), 10000);
                try {
                    jobs = await withAbortSignal(listJobs({ includeDismissed: false, account, signal: controller.signal }), controller.signal);
                    break;
                } catch (error) {
                    if (controller.signal.reason !== RECONNECT_REASON) throw error;
                } finally {
                    clearTimeout(timeout);
                    cycle.controller = null;
                }
            }
        } catch {
            return;
        } finally {
            if (activeDiscovery === cycle) activeDiscovery = null;
        }
        if (account !== getCurrentUserHandle()) return;
        let finished = null;
        for (const job of jobs) {
            if (job?.type !== 'media.roleplay-workflow' || job.parentId) continue;
            const key = job.intent?.media?.operationKey;
            const source = job.intent?.source?.locator;
            if (!key || typeof source?.group !== 'boolean') continue;
            const locator = source.group
                ? { ...source, groupId: String(job.intent?.source?.groupId ?? source.groupId ?? '') }
                : source;
            if (!matchesCurrentWorkflowLocator(locator)) continue;
            const name = source.group ? 'group.reply' : (job.intent?.request?.named?.name ?? null);
            if (!TERMINAL.has(job.state)) {
                const capabilityPromise = probeServerReplyCapability(key, account);
                observeRoleplayWorkflowJob(job.id, { key, name, locator, account,
                    capabilityPromise,
                    messageIndex: job.intent?.source?.message?.index ?? job.intent?.source?.range?.start });
            } else if (observed.has(job.id)) {
                observed.get(job.id)?.onTerminal?.(job);
            } else if (!finished && job.state === 'completed') {
                finished = { key, name, locator,
                    agentsFailed: job.result?.result?.agentsFailed === true || job.result?.agentsFailed === true };
            }
        }
        if (finished && (!cycle.attachOnly || finished.agentsFailed) && !busyName && !isGenerating() && !isChatSaving && !activeReload) {
            await readback(finished.key, finished.name, { locator: finished.locator, account, passive: true }).catch(() => {});
        }
        if (cycle.reconnectedPromises.size) {
            await Promise.allSettled([...cycle.reconnectedPromises]);
        }
    })();
    activeDiscovery = cycle;
    return cycle.promise;
}

let initialised = false;

/**
 * Reopen without replay. The page that reopens a chat finds the accepted workflows
 * already in the job log, so it reattaches to the ones still running and reads
 * the finished receipt back exactly once. It never submits anything again, and a
 * receipt outlives the job that produced it.
 */
export function initNativeRoleplayWorkflows() {
    if (initialised) return;
    initialised = true;
    const isVisible = () => typeof document === 'undefined' || document.visibilityState === 'visible';
    const resume = () => {
        if (isVisible()) void resumeNativeRoleplayWorkflowObservation();
    };
    const reconnect = () => {
        void resumeNativeRoleplayWorkflowObservation({ reconnect: true });
    };
    resume();
    document?.addEventListener?.('visibilitychange', () => {
        if (isVisible()) { reconnect(); void flushPendingKeptReply(); }
    });
    globalThis.addEventListener?.('pageshow', event => {
        if (event?.persisted) reconnect();
        void flushPendingKeptReply();
    });
    globalThis.addEventListener?.('online', reconnect);
    // The account binding arrives after the first paint, so discovery retries then.
    globalThis.addEventListener?.('sb:roleplay-account-bound', resume);
    prewarmDialogueColorsModule();
    eventSource.on(event_types.CHAT_CHANGED, (_chatId, change) => {
        prewarmDialogueColorsModule();
        syncJobControls();
        void flushPendingKeptReply();
        // Neconyan: a chat that only caught up with its saved copy was not opened again, so its jobs
        // are already being followed.
        if (change?.sameChat === true) return;
        if (isVisible() && getCurrentChatId() && !busyName && !isGenerating() && !activeReload) {
            void resumeNativeRoleplayWorkflowObservation({ attachOnly: true });
        }
    });
}
