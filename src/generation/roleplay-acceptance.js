/**
 * The native acceptance of one named Roleplay workflow, and the owner's readback
 * of its permanent receipt.
 *
 * The browser names a workflow, names the saved chat it answers, and hands over
 * only the text a user typed. Everything else - the anchor, the prompt window,
 * the World Info trigger, the prompt contributions, the connection and the
 * durable write - is captured here under the account lock, so one accepted
 * request is one bounded server workflow whose receipt outlives its job.
 *
 * Replaying an accepted key never repeats paid work: the media receipt is
 * reserved under the same key, so a second submission returns the first
 * acceptance and later reads return its finished result.
 */
import path from 'node:path';
import { rewriteControlEvidence } from '../../public/scripts/story-rewrite-evidence.js';
import sanitize from 'sanitize-filename';
import { normalizeLocator, readJson } from '../mewmory/store.js';
import { roleplayAccountBase, saveRoleplayAccount, withRoleplayAccount } from '../roleplay-store.js';
import { getJob, releaseJob } from '../jobs/store.js';
import { captureRoleplaySourceFromSavedChatLocked, readRoleplayChatLocked, readRoleplayEntityLocked } from './roleplay-source.js';
import { captureGenerationBinding, captureProfilePresetBinding, getChatProfileContextLimit, MAX_BINDING_TEMPERATURE, resolveGenerationProfile, withBindingTemperature } from './profiles.js';
import { readNativeMediaJobPublicationForOwner, readNativeMediaJobResultForOwner } from './media-jobs.js';
import { captureRoleplayNamedWorkflow, ROLEPLAY_WORKFLOW_NAMES } from './roleplay-workflow-named.js';
import { admitRoleplayWorkflowJob, captureRoleplayWorkflowRequest, MAX_WORKFLOW_TOKENS } from './roleplay-workflow.js';
import { closeUnstartedRoleplayWorkflow } from './roleplay-workflow-cancellation.js';
import { MAX_DIRECTOR_REASON_LENGTH } from '../../public/scripts/group-chat-turn-state.js';
import { admitAgentJob, captureAgentRequest } from './agent-jobs.js';
import { normalizeBrowserMacroNames } from '../macros/browser-only.js';
import { getRoleplaySourceMessageRevision } from '../../public/scripts/neconyan-conversation/roleplay-source.js';
import { groupSceneTurnNeedsPage } from '../../public/scripts/group-chat-visibility.js';
import { readRoleplayKeptReply, reconcileRoleplayKeptReplyFamily, roleplayKeptReplyPending, ROLEPLAY_REPLY_CAPABILITY } from './roleplay-kept-reply.js';
import { uiText } from '../../public/scripts/ui-text.js';
import { formatLocaleSlots } from '../../public/scripts/localization-format.js';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const MAX_KEY_LENGTH = 256;
const MAX_REVISION_BYTES = 512 * 1024;
const MAX_BUNDLED_MACRO_BYTES = 64 * 1024;
const BUNDLED_MACRO_NAMES = ['dialoguecolors'];
const LEGACY_REPLY_BACKENDS = new Set(['kobold', 'novel', 'horde']);
const SUBMISSION = ['key', 'name', 'intent', 'source', 'anchor', 'messageRevision', 'groupRevision', 'maxTokens', 'account', 'acknowledgement', 'bundledMacros', 'browserMacros', 'mewmoryCatchUpOverride',
    'connectionProfileId', 'presetName', 'connectionRole', 'temperature', 'storyControls'];
const CONNECTION_ROLE = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_PRESET_NAME = 200;
const ANCHOR_FIELDS = ['messageIndex', 'chosen'];

const invalid = (message, code = 'roleplay_workflow_invalid') => Object.assign(new Error(message), { status: 400, apiError: code });
const changed = (message, code = 'roleplay_workflow_changed') => Object.assign(new Error(message), { status: 409, apiError: code });

function assertKeys(value, allowed, label) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid(`Invalid ${label}.`);
    for (const key of Object.keys(value)) {
        if (!allowed.includes(key)) throw invalid(`Unexpected ${label} field: ${key}`);
    }
}

function identifier(value, label) {
    const parsed = typeof value === 'string' ? value.trim() : '';
    if (!parsed || parsed === '__proto__' || parsed === 'prototype' || parsed === 'constructor') throw invalid(`Invalid ${label}.`);
    return parsed;
}

function savedFilename(value, label) {
    // Keep the exact disk name after validation, not the trimmed identifier.
    identifier(value, label);
    return value;
}

function revision(value, label) {
    if (typeof value !== 'string' || !value) throw invalid(`Invalid ${label}.`);
    if (Buffer.byteLength(value, 'utf8') > MAX_REVISION_BYTES) throw invalid(`Oversized ${label}.`);
    return value;
}

/**
 * The optional page-captured bundled macros. Only the named macros this build
 * understands travel, and only as text the page already resolved: an explicit
 * empty string is kept as the captured answer that the macro delivers nothing,
 * while malformed, oversized or still-unresolved text is refused before any
 * job is admitted.
 */
function bundledMacros(value) {
    if (value === undefined) return undefined;
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid('Invalid bundled macro capture.');
    const keys = Object.keys(value);
    if (!keys.length || keys.some(key => !BUNDLED_MACRO_NAMES.includes(key))) throw invalid('Invalid bundled macro capture.');
    const captured = {};
    for (const key of keys) {
        const text = value[key];
        if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > MAX_BUNDLED_MACRO_BYTES || text.includes('{{')) {
            throw invalid('Invalid bundled macro capture.');
        }
        captured[key] = text;
    }
    return captured;
}

/**
 * The optional names of browser-local custom macros the page currently has
 * active. Only names travel; the server merges them into the same refusal
 * vocabulary it already reads from saved macros. An absent field keeps the old
 * accepted snapshot shape and hash, while a malformed one is refused before any
 * job is admitted.
 */
function browserMacros(value) {
    if (value === undefined) return undefined;
    const names = normalizeBrowserMacroNames(value);
    if (!names) throw invalid('Invalid browser macro list.');
    return names;
}

/**
 * Story Studio's separate connection for one Story passage: a saved Chat
 * Completion profile and, optionally, one of that backend's completion presets,
 * with the Studio role the caller is running. Nothing saved is changed; the
 * submission only records which saved profile and preset this one passage reads,
 * and the profile keeps its own preset for every other caller.
 */
function connectionOverride(body, name) {
    const role = body.connectionRole;
    if (role !== undefined && (typeof role !== 'string' || !CONNECTION_ROLE.test(role))) throw invalid('Invalid Meownuscript connection role.');
    const temperature = connectionTemperature(body.temperature);
    if (body.connectionProfileId === undefined && body.presetName === undefined) {
        if (role !== undefined) throw invalid('A Meownuscript connection role needs a saved connection.');
        if (temperature !== null) {
            if (name === 'story.passage' || name === 'story.swipe') return { temperature };
            throw invalid('A Meownuscript temperature needs a saved connection.');
        }
        return undefined;
    }
    if (name !== 'story.passage' && name !== 'story.swipe') throw invalid('Only a Story passage can use a separate saved connection.');
    if (typeof body.connectionProfileId !== 'string' || !CONNECTION_ROLE.test(body.connectionProfileId)) throw invalid('Invalid saved connection.');
    const preset = body.presetName;
    if (preset !== undefined && (typeof preset !== 'string' || !preset || preset.length > MAX_PRESET_NAME || sanitize(preset) !== preset)) {
        throw invalid('Invalid completion preset.');
    }
    return {
        role: role ?? '',
        connectionProfileId: body.connectionProfileId,
        controls: body.storyControls,
        ...(preset !== undefined ? { presetName: preset } : {}),
        ...(temperature !== null ? { temperature } : {}),
    };
}

/**
 * The optional temperature one Studio role sends with its saved connection:
 * a finite number from 0 to 2, or nothing to keep the profile's own value.
 */
function connectionTemperature(value) {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > MAX_BINDING_TEMPERATURE) {
        throw invalid('Invalid Meownuscript temperature.');
    }
    return value;
}

function chatName(value) {
    let chat = savedFilename(value, 'chat name');
    while (/\.jsonl$/i.test(chat)) chat = chat.replace(/\.jsonl$/i, '');
    if (!chat.trim() || sanitize(chat) !== chat) throw invalid('Invalid chat name.');
    return chat;
}

function accountStamp(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)
        || Object.keys(value).some(key => !['accountId', 'dataEpoch'].includes(key))
        || typeof value.accountId !== 'string' || !UUID.test(value.accountId)
        || !Number.isSafeInteger(value.dataEpoch) || value.dataEpoch < 1) {
        throw changed('Reload the page before submitting a Roleplay workflow.', 'roleplay_account_changed');
    }
    return { accountId: value.accountId, dataEpoch: value.dataEpoch };
}

/**
 * One named workflow submission. The anchor kind is the server's own: `end`
 * appends after the saved chat, `last` answers the chat's own final model
 * message, and `chosen` answers the message the browser named, which is a
 * deliberate user choice rather than sampling.
 */
export function normalizeRoleplayWorkflowSubmission(body = {}) {
    assertKeys(body, SUBMISSION, 'workflow submission');
    if (body.mewmoryCatchUpOverride !== undefined && body.mewmoryCatchUpOverride !== 'reply') throw invalid('Invalid memory catch-up choice.');
    assertKeys(body.source, ['locator'], 'workflow source');
    assertKeys(body.source.locator, ['chat', 'avatar', 'group'], 'workflow locator');
    const key = identifier(body.key, 'workflow key');
    if (key.length > MAX_KEY_LENGTH) throw invalid('The workflow key is too long.');
    const name = identifier(body.name, 'workflow name');
    if (!ROLEPLAY_WORKFLOW_NAMES[name]) throw invalid('Unknown named Roleplay workflow.');
    if (typeof body.source.locator.group !== 'boolean') throw invalid('Invalid workflow locator group flag.');
    if (body.source.locator.group) throw invalid('A named workflow answers one speaker, not a group turn.');
    const avatar = body.source.locator.avatar === undefined || body.source.locator.avatar === ''
        ? '' : savedFilename(body.source.locator.avatar, 'character file');
    if (!avatar || sanitize(avatar) !== avatar) throw invalid('A chat workflow needs a character file.');
    const named = captureRoleplayNamedWorkflow(name, body.intent ?? {});
    assertKeys(body.anchor, ANCHOR_FIELDS, 'workflow anchor');
    // The browser names the message the user was looking at. `chosen` says it was
    // a deliberate pick; otherwise the server's own anchor derivation must agree
    // with it, so a chat that moved on is refused rather than answered elsewhere.
    if (typeof body.anchor.chosen !== 'boolean') throw invalid('Invalid workflow anchor choice.');
    if (named.anchor === 'chosen' && body.anchor.chosen !== true) throw invalid('This workflow needs a message the user chose.');
    if (named.anchor !== 'chosen' && body.anchor.chosen) throw invalid('This workflow answers the chat itself, not a chosen message.');
    const messageIndex = body.anchor.messageIndex;
    if (!Number.isSafeInteger(messageIndex) || messageIndex < 0) throw invalid('Invalid workflow message index.');
    const maxTokens = body.maxTokens === undefined || body.maxTokens === null ? null : body.maxTokens;
    if (maxTokens !== null && (!Number.isSafeInteger(maxTokens) || maxTokens < 1 || maxTokens > MAX_WORKFLOW_TOKENS)) throw invalid('Invalid workflow token limit.');
    const settingsRevision = body.acknowledgement?.settingsRevision;
    if (!Number.isSafeInteger(settingsRevision) || settingsRevision < 0) throw invalid('Invalid settings revision.');
    const connection = connectionOverride(body, name);
    return { key, name, named, ...(connection ? { connection } : {}),
        locator: { chat: chatName(body.source.locator.chat), avatar, group: false },
        messageIndex, chosen: body.anchor.chosen === true, messageRevision: revision(body.messageRevision, 'message revision'),
        maxTokens, bundledMacros: bundledMacros(body.bundledMacros), browserMacros: browserMacros(body.browserMacros),
        ...(body.mewmoryCatchUpOverride ? { mewmoryCatchUpOverride: body.mewmoryCatchUpOverride } : {}),
        account: accountStamp(body.account),
        acknowledgement: replyAcknowledgement(body.acknowledgement, settingsRevision) };
}

/** Sampler evidence is request-local. Only validated fields reach the accepted binding. */
function replyAcknowledgement(acknowledgement, settingsRevision) {
    return { account: identifier(acknowledgement?.account, 'account handle'), settingsRevision,
        ...(acknowledgement?.samplerEvidence ? { samplerEvidence: acknowledgement.samplerEvidence } : {}) };
}

/** The reply length the acknowledged connection declares, and the label for where it was read. */
function configuredReplyLength(directories, binding) {
    const settings = readJson(path.join(directories.root, 'settings.json'), {});
    if (binding?.backend === 'text') return { raw: settings.amount_gen, source: 'text-connection' };
    if (LEGACY_REPLY_BACKENDS.has(binding?.backend)) return { raw: settings.amount_gen, source: 'legacy' };
    // A separate saved connection declares its own reply length in its preset.
    const material = binding?.kind === 'profile' ? resolveGenerationProfile(directories, binding) : null;
    return { raw: material?.preset?.openai_max_tokens ?? settings.oai_settings?.openai_max_tokens,
        source: material ? 'profile' : 'connection' };
}

/**
 * A workflow with no stated token limit takes the acknowledged connection's
 * configured reply length as it is, lowered only by the accepted pipeline
 * ceiling. There is no floor, no context window and no invented default: the
 * existing acceptance check decides whether the budget fits the saved context
 * and refuses it when it does not, and a connection with no usable length
 * refuses with a named error instead of guessing a budget.
 */
export function workflowTokenLimit(directories, binding, requested) {
    if (requested !== null) return requested;
    const { raw, source } = configuredReplyLength(directories, binding);
    const configured = Number(raw);
    if (!Number.isSafeInteger(configured) || configured < 1) {
        throw invalid(uiText('This chat\'s connection has no reply length set. Set a reply length in the connection settings before using Roleplay workflows.'),
            'roleplay_workflow_budget_unset');
    }
    const contextLimit = getChatProfileContextLimit(directories, binding);
    if (!Number.isSafeInteger(contextLimit)) throw changed(uiText('The saved context size is missing or not a usable number. Save a context size in the connection settings before using Roleplay workflows.'), 'roleplay_workflow_context');
    if (contextLimit <= 128) throw changed(formatLocaleSlots(uiText('The saved context size (${0}) is too small for a Roleplay workflow.'), contextLimit), 'roleplay_workflow_context');
    const budget = Math.min(configured, MAX_WORKFLOW_TOKENS);
    console.info('Roleplay workflow reply length', { maxTokens: budget, source });
    return budget;
}

function submissionScope(request) {
    const owner = request?.user?.profile?.handle;
    const directories = request?.user?.directories;
    if (!owner || !directories?.root) throw Object.assign(new Error('An authenticated account is required.'), { status: 401 });
    const base = roleplayAccountBase(directories);
    if (!base) throw changed('This account has no protected Roleplay storage yet.', 'roleplay_account_unavailable');
    return { base, owner, directories };
}

/** The saved chat's own final model message, so a miscounted browser cannot retarget a write. */
function lastModelIndex(records) {
    const messages = records.slice(1);
    for (let index = messages.length - 1; index >= 0; index -= 1) {
        const message = messages[index];
        if (message?.is_user !== true && message?.role !== 'user' && message?.is_system !== true) return index;
    }
    return null;
}

/** The last block the host would continue, whoever wrote it. A hidden system block is never a target. */
function lastBlockIndex(records) {
    const messages = records.slice(1);
    for (let index = messages.length - 1; index >= 0; index -= 1) {
        if (messages[index]?.is_system !== true) return index;
    }
    return null;
}

/**
 * Resolve the anchor and capture the protected source under one account lock, so
 * the message the named effect writes is the message the saved chat had when the
 * lock was taken.
 */
function captureWorkflowSource(base, account, submission) {
    return withRoleplayAccount(base, account, lease => {
        const locator = normalizeLocator(submission.locator);
        const saved = readRoleplayChatLocked(lease, locator);
        const messages = saved.records.slice(1);
        const anchor = submission.named.anchor;
        let index = null;
        if (anchor === 'chosen') {
            index = submission.messageIndex;
        } else if (anchor === 'end') {
            if (!messages.length) throw changed(uiText('The saved Roleplay chat has no message to answer.'), 'roleplay_workflow_anchor');
            index = messages.length - 1;
        } else if (anchor === 'block') {
            index = lastBlockIndex(saved.records);
            if (index === null) throw changed('The saved Roleplay chat has no block to continue.', 'roleplay_workflow_anchor');
        } else {
            index = lastModelIndex(saved.records);
            if (index === null) throw changed(uiText('The saved Roleplay chat has no model message to answer.'), 'roleplay_workflow_anchor');
        }
        // The server's own anchor must be the message the user was looking at, so a
        // chat that moved on cannot absorb a different intent.
        if (index !== submission.messageIndex) {
            throw changed('The saved Roleplay chat moved on after this workflow was captured.', 'roleplay_workflow_anchor');
        }
        if (!messages[index] || getRoleplaySourceMessageRevision(messages[index], submission.name) !== submission.messageRevision) {
            throw changed('The saved Roleplay message changed after this workflow was captured.', 'roleplay_workflow_changed');
        }
        if (submission.named.name === 'story.swipe') {
            const message = messages[index];
            const extra = message.extra ?? {};
            const cut = extra.story_mode;
            const overswipe = extra.overswipe_behavior;
            const pristineGreeting = index === 0 && !saved.records[0]?.chat_metadata?.tainted;
            if (index !== messages.length - 1 || extra.isSmallSys || extra.swipeable === false || extra.mewmoryKeepHidden || cut?.compacted
                || (message.swipes && (!Array.isArray(message.swipes) || !Number.isInteger(message.swipe_id) || message.swipes[message.swipe_id] !== message.mes))
                || (typeof overswipe === 'string' ? overswipe !== 'regenerate' : pristineGreeting)
                || (cut && (Object.hasOwn(cut, 'cuts') || Object.hasOwn(cut, 'revision')))) {
                throw changed('This saved passage cannot add a new swipe.', 'roleplay_workflow_anchor');
            }
        }
        // An append anchors the whole chat, so its source carries no message anchor.
        const captured = captureRoleplaySourceFromSavedChatLocked(lease, saved, { locator,
            ...(submission.named.effect === 'append' ? {}
                : submission.named.effect === 'replace'
                    ? { range: { start: index, count: 1 } } : { message: index }) });
        if (saved.changed || captured.changed) saveRoleplayAccount(lease);
        return { source: captured.source, index };
    });
}

/**
 * Accept one named workflow. The connection and the bounded request are captured
 * after the source, and the admission re-asserts the source under its own lock,
 * so a chat that changed in between is refused before any paid work starts.
 */
export async function acceptRoleplayNamedWorkflow(request, body = {}) {
    const { base, owner, directories } = submissionScope(request);
    const submission = normalizeRoleplayWorkflowSubmission(body);
    if (submission.acknowledgement.account !== owner) throw changed('This account does not match the saved one.');
    const captured = captureWorkflowSource(base, submission.account, submission);
    let binding;
    if (submission.connection?.connectionProfileId) {
        // A separate saved connection is read, never written: its own refusals
        // (a missing profile or preset) are returned as they are.
        const profile = captureGenerationBinding(directories, { kind: 'profile', profileId: submission.connection.connectionProfileId });
        if (profile.profileId !== submission.connection.connectionProfileId) throw changed('The saved connection profile no longer exists.');
        const original = resolveGenerationProfile(directories, profile).profile;
        binding = captureProfilePresetBinding(directories, profile, submission.connection.presetName);
        const material = resolveGenerationProfile(directories, binding);
        if (await rewriteControlEvidence(original, material.preset, material.backend === 'text' ? material.instruct : null) !== submission.connection.controls) {
            throw changed('The selected Story connection or preset changed. Refresh Role routing before generating.');
        }
    } else {
        try {
            binding = captureGenerationBinding(directories, { kind: 'active' }, submission.acknowledgement);
        } catch (error) {
            // A stale acknowledgement is the one refusal a caller can clear for itself.
            if (error?.status !== 409) throw error;
            throw changed('The active connection settings are not acknowledged. Save them before generating a reply.', 'roleplay_settings_ack_required');
        }
    }
    binding = withBindingTemperature(binding, submission.connection?.temperature);
    const maxTokens = workflowTokenLimit(directories, binding, submission.maxTokens);
    const workflow = captureRoleplayWorkflowRequest(base, submission.account, captured.source,
        { avatar: submission.locator.avatar, binding, maxTokens, named: submission.named, mewmoryCatchUpOverride: submission.mewmoryCatchUpOverride,
            bundledMacros: submission.bundledMacros, browserMacros: submission.browserMacros });
    const accepted = admitRoleplayWorkflowJob(base, submission.account,
        { operationKey: submission.key, source: captured.source, request: workflow });
    if (accepted.jobId) releaseJob(directories, accepted.jobId);
    const { connection } = submission;
    return { key: submission.key, name: submission.name, jobId: accepted.jobId ?? null,
        created: accepted.created !== false, state: accepted.state ?? null,
        ...(accepted.result ? { result: accepted.result } : {}),
        ...(connection ? { connection: { kind: binding.kind, ...(binding.kind === 'profile' ? { profileId: binding.profileId, role: connection.role } : {}),
            ...(connection.presetName !== undefined ? { presetName: connection.presetName } : {}),
            ...(connection.temperature !== undefined ? { temperature: connection.temperature } : {}) } } : {}),
        capabilities: { ...ROLEPLAY_REPLY_CAPABILITY },
        write: { instanceId: captured.source.instanceId, revision: captured.source.revision } };
}

const GROUP_SUBMISSION = ['key', 'name', 'source', 'messageCount', 'forcedAvatars', 'generationId', 'maxTokens', 'account', 'acknowledgement', 'bundledMacros', 'browserMacros', 'mewmoryCatchUpOverride', 'directorReason'];

/**
 * One whole group turn. The page names the saved group chat, how many messages it
 * saw and the speakers it chose from the group settings, in order. The server
 * checks every speaker is an enabled member and writes each reply itself.
 */
export function normalizeRoleplayGroupSubmission(body = {}) {
    assertKeys(body, GROUP_SUBMISSION, 'group submission');
    if (body.mewmoryCatchUpOverride !== undefined && body.mewmoryCatchUpOverride !== 'reply') throw invalid('Invalid memory catch-up choice.');
    assertKeys(body.source, ['locator'], 'group source');
    assertKeys(body.source.locator, ['chat', 'group', 'groupId'], 'group locator');
    const key = identifier(body.key, 'workflow key');
    if (key.length > MAX_KEY_LENGTH) throw invalid('The workflow key is too long.');
    if (body.name !== undefined && body.name !== 'group.reply') throw invalid('Unknown group workflow.');
    if (body.source.locator.group !== true) throw invalid('A group turn needs a group chat.');
    const groupId = identifier(body.source.locator.groupId, 'group id');
    const messageCount = body.messageCount;
    if (!Number.isSafeInteger(messageCount) || messageCount < 0) throw invalid('Invalid group message count.');
    const forcedAvatars = body.forcedAvatars;
    if (!Array.isArray(forcedAvatars) || !forcedAvatars.length
        || forcedAvatars.some(avatar => typeof avatar !== 'string' || !avatar || sanitize(avatar) !== avatar)) {
        throw invalid('A group turn needs its chosen speakers.');
    }
    if (!Number.isSafeInteger(body.generationId) || body.generationId < 0) throw invalid('Invalid group generation id.');
    const directorReason = body.directorReason ?? '';
    if (typeof directorReason !== 'string' || directorReason.length > MAX_DIRECTOR_REASON_LENGTH) throw invalid('Invalid Scene Director note.');
    const maxTokens = body.maxTokens === undefined || body.maxTokens === null ? null : body.maxTokens;
    if (maxTokens !== null && (!Number.isSafeInteger(maxTokens) || maxTokens < 1 || maxTokens > MAX_WORKFLOW_TOKENS)) throw invalid('Invalid workflow token limit.');
    const settingsRevision = body.acknowledgement?.settingsRevision;
    if (!Number.isSafeInteger(settingsRevision) || settingsRevision < 0) throw invalid('Invalid settings revision.');
    return { key, locator: { chat: chatName(body.source.locator.chat), avatar: '', group: true }, groupId, messageCount,
        forcedAvatars: [...forcedAvatars], generationId: body.generationId, maxTokens, bundledMacros: bundledMacros(body.bundledMacros),
        browserMacros: browserMacros(body.browserMacros), account: accountStamp(body.account),
        ...(body.mewmoryCatchUpOverride ? { mewmoryCatchUpOverride: body.mewmoryCatchUpOverride } : {}),
        ...(directorReason.trim() ? { directorReason: directorReason.trim() } : {}),
        acknowledgement: replyAcknowledgement(body.acknowledgement, settingsRevision) };
}

/**
 * Server group replies follow the saved scene, whispers and the line each
 * speaker answers, but a chosen speaker who is away stays in the page.
 */
function assertGroupSceneOpen(lease, records, groupId, speakers) {
    const group = readRoleplayEntityLocked(lease, 'group', groupId).data;
    if (groupSceneTurnNeedsPage(records[0]?.chat_metadata, group.members ?? [], speakers)) {
        throw changed('This group scene turn has to be written in the browser.', 'roleplay_group_scene');
    }
}

/**
 * Accept one whole group turn. The saved chat must still have the messages the page
 * saw, so a chat that moved on is refused rather than answered by the wrong speakers.
 */
export async function acceptRoleplayGroupTurn(request, body = {}) {
    const { base, owner, directories } = submissionScope(request);
    const submission = normalizeRoleplayGroupSubmission(body);
    if (submission.acknowledgement.account !== owner) throw changed('This account does not match the saved one.');
    const source = withRoleplayAccount(base, submission.account, lease => {
        const saved = readRoleplayChatLocked(lease, submission.locator);
        if (saved.records.length - 1 !== submission.messageCount) {
            throw changed('The saved group chat moved on after this turn was captured.', 'roleplay_workflow_anchor');
        }
        assertGroupSceneOpen(lease, saved.records, submission.groupId, submission.forcedAvatars);
        const captured = captureRoleplaySourceFromSavedChatLocked(lease, saved, { locator: submission.locator, groupId: submission.groupId });
        if (saved.changed || captured.changed) saveRoleplayAccount(lease);
        return captured.source;
    });
    let binding;
    try {
        binding = captureGenerationBinding(directories, { kind: 'active' }, submission.acknowledgement);
    } catch (error) {
        if (error?.status !== 409) throw error;
        throw changed('The active connection settings are not acknowledged. Save them before generating a reply.', 'roleplay_settings_ack_required');
    }
    const maxTokens = workflowTokenLimit(directories, binding, submission.maxTokens);
    const workflow = captureRoleplayWorkflowRequest(base, submission.account, source, { binding, maxTokens, effect: 'append',
        forcedAvatars: submission.forcedAvatars, generationId: submission.generationId, mewmoryCatchUpOverride: submission.mewmoryCatchUpOverride,
        bundledMacros: submission.bundledMacros, browserMacros: submission.browserMacros, directorReason: submission.directorReason });
    const accepted = admitRoleplayWorkflowJob(base, submission.account, { operationKey: submission.key, source, request: workflow });
    if (accepted.jobId) releaseJob(directories, accepted.jobId);
    return { key: submission.key, name: 'group.reply', jobId: accepted.jobId ?? null,
        created: accepted.created !== false, state: accepted.state ?? null,
        ...(accepted.result ? { result: accepted.result } : {}),
        capabilities: { ...ROLEPLAY_REPLY_CAPABILITY },
        write: { instanceId: source.instanceId, revision: source.revision } };
}

const AGENT_SUBMISSION = ['key', 'mode', 'agentIds', 'companionId', 'source', 'messageIndex', 'messageRevision', 'account', 'acknowledgement'];

/**
 * One manual Agent action on a saved message: the same Run, Rerun, Retry and
 * repair choices the Agents panel offers, named by mode and Agent ids.
 */
export function normalizeRoleplayAgentSubmission(body = {}) {
    assertKeys(body, AGENT_SUBMISSION, 'Agent submission');
    assertKeys(body.source, ['locator'], 'Agent source');
    assertKeys(body.source.locator, ['chat', 'avatar', 'group'], 'Agent locator');
    const key = identifier(body.key, 'Agent key');
    if (key.length > MAX_KEY_LENGTH) throw invalid('The Agent key is too long.');
    if (body.source.locator.group !== false) throw invalid('Server Agent actions answer one character chat.');
    const avatar = savedFilename(body.source.locator.avatar, 'character file');
    if (sanitize(avatar) !== avatar) throw invalid('Invalid character file.');
    const mode = identifier(body.mode, 'Agent mode');
    const agentIds = body.agentIds ?? [];
    if (!Array.isArray(agentIds) || agentIds.some(id => typeof id !== 'string' || !id)) throw invalid('Invalid Agent selection.');
    const companionId = body.companionId === undefined || body.companionId === '' ? '' : identifier(body.companionId, 'companion id');
    const messageIndex = body.messageIndex;
    if (!Number.isSafeInteger(messageIndex) || messageIndex < 0) throw invalid('Invalid Agent message index.');
    const settingsRevision = body.acknowledgement?.settingsRevision;
    if (!Number.isSafeInteger(settingsRevision) || settingsRevision < 0) throw invalid('Invalid settings revision.');
    return { key, mode, agentIds: [...agentIds], companionId, locator: { chat: chatName(body.source.locator.chat), avatar, group: false },
        messageIndex, messageRevision: revision(body.messageRevision, 'message revision'), account: accountStamp(body.account),
        acknowledgement: { account: identifier(body.acknowledgement?.account, 'account handle'), settingsRevision } };
}

/**
 * Accept one manual Agent action as a protected server job, so it finishes and
 * saves even when the page closes. The message must still be the one the page
 * showed, and the active connection must be the acknowledged one.
 */
export async function acceptRoleplayAgentAction(request, body = {}) {
    const { base, owner, directories } = submissionScope(request);
    const submission = normalizeRoleplayAgentSubmission(body);
    if (submission.acknowledgement.account !== owner) throw changed('This account does not match the saved one.');
    const source = withRoleplayAccount(base, submission.account, lease => {
        const locator = normalizeLocator(submission.locator);
        const saved = readRoleplayChatLocked(lease, locator);
        const message = saved.records.slice(1)[submission.messageIndex];
        if (!message || getRoleplaySourceMessageRevision(message) !== submission.messageRevision) {
            throw changed('The saved Roleplay message changed after this Agent action was chosen.', 'roleplay_workflow_changed');
        }
        const captured = captureRoleplaySourceFromSavedChatLocked(lease, saved, { locator, message: submission.messageIndex });
        if (saved.changed || captured.changed) saveRoleplayAccount(lease);
        return captured.source;
    });
    const connection = { kind: 'active' };
    try {
        captureGenerationBinding(directories, connection, submission.acknowledgement);
    } catch (error) {
        if (error?.status !== 409) throw error;
        throw changed('The active connection settings are not acknowledged. Save them before running an Agent.', 'roleplay_settings_ack_required');
    }
    const agentRequest = captureAgentRequest(base, submission.account, source, { avatar: submission.locator.avatar,
        mode: submission.mode, agentIds: submission.agentIds, companionId: submission.companionId,
        connection, acknowledgement: submission.acknowledgement });
    const accepted = admitAgentJob(base, submission.account, { operationKey: submission.key, source, request: agentRequest });
    if (accepted.jobId) releaseJob(directories, accepted.jobId);
    return { key: submission.key, mode: submission.mode, jobId: accepted.jobId ?? null,
        created: accepted.created !== false, state: accepted.state ?? null,
        ...(accepted.result ? { result: accepted.result } : {}) };
}

/**
 * The owner's readback for one submitted key. A pruned job, a finished write and
 * a never-accepted key are all answered without new work, which is what lets a
 * reopened page recover its result instead of replaying the submission.
 */
export function readRoleplayWorkflowReceipt(request, key) {
    const { base } = submissionScope(request);
    const operationKey = typeof key === 'string' ? key.trim() : '';
    if (!operationKey || operationKey.length > MAX_KEY_LENGTH) throw invalid('Invalid workflow key.');
    let receipt = readNativeMediaJobResultForOwner(base, { operationKey, allowUnsettled: true });
    if (receipt?.state === 'accepted' && closeUnstartedRoleplayWorkflow({ ...base, job: getJob(base.directories, receipt.jobId) })) {
        receipt = readNativeMediaJobResultForOwner(base, { operationKey, allowUnsettled: true });
    }
    if (receipt?.jobId && roleplayKeptReplyPending({ directories: base.directories, jobId: receipt.jobId })) {
        try { reconcileRoleplayKeptReplyFamily({ directories: base.directories, owner: base.owner, jobId: receipt.jobId }); } catch { /* Readback still reports pending. */ }
    }
    const publication = readNativeMediaJobPublicationForOwner(base, { operationKey });
    return { key: operationKey, accepted: Boolean(receipt), state: receipt?.state ?? null,
        jobId: receipt?.jobId ?? null, result: receipt?.result ?? null,
        publication: publication?.publication ?? 'none',
        capabilities: { ...ROLEPLAY_REPLY_CAPABILITY },
        keptReply: receipt?.jobId ? readRoleplayKeptReply({ directories: base.directories, jobId: receipt.jobId }) : null,
        keptReplyPending: receipt?.jobId ? roleplayKeptReplyPending({ directories: base.directories, jobId: receipt.jobId }) : false };
}
