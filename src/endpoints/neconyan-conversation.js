import express from 'express';
import { RateLimiterMemory } from 'rate-limiter-flexible';
import { buildAssistantKnowledge, getAssistantKnowledgeBudget } from '../../public/scripts/neconyan-assistant-knowledge.js';
import { imageInputFields } from '../../public/scripts/prompt-media-policy.js';

import { getSettingsRevision, getSettingsVersion } from '../settings-version.js';
import { extractCharacterReplyCommandParts, normalizeConversationOutputText } from '../../public/scripts/neconyan-conversation/generation-utils.js';
import { CONVERSATION_STORE_KEY, MAX_THREAD_MESSAGES } from '../../public/scripts/neconyan-conversation/constants.js';
import { getIpAddress, retryAfter } from '../express-common.js';
import { abortOnRequestClose, getConfigValue } from '../util.js';

// Import from modular files
import {
    isObject,
    getRequestPersonaId,
    getRequestAvatar,
    getRequestGroupId,
    validateAvatar,
    validateConversationPayload,
    validateConversationScope,
    validateGenerationPayload,
    validateCharacterOverride,
    validateStoreStructure,
    repairConversationBranchMessageIds,
    seedConversationReadBoundary,
    MAX_CONVERSATION_MESSAGE_TEXT_LENGTH,
    MAX_CONVERSATION_MESSAGE_FIELD_LENGTH,
    MAX_CONVERSATION_STORE_BYTES,
    MAX_CONVERSATION_STORE_ENTRIES,
} from './conversation-utils.js';
import {
    readUserSettingsWithStatus,
    ensureConversationStore,
    readConversationStoreForWrite,
    saveConversationStore,
    getConversationThreadKey,
    respondSaveResult,
} from './conversation-store.js';
import {
    normalizeConversationGroupRecord,
    getConversationGroups,
    createConversationGroupRecord,
    authorizeConversationGroup,
} from './conversation-groups.js';
import {
    canonicalizeConversationGroupThread,
    getConversationThreadStore,
    getActiveConversationBranch,
} from './conversation-threads.js';
import {
    appendConversationMessage,
    createConversationMessage,
    getIncomingMessage,
    refreshBranchPreview,
    buildConversationMessageReplyReference,
    hasConversationMessageId,
    validateConversationMessageInput,
} from './conversation-messages.js';
import {
    getCharacterData,
    getConversationGroupParticipantNames,
    getConversationSettings,
    normalizeConversationSettings,
    getDefaultDirective,
    buildConversationPromptMessages,
    buildConversationSystemPrompt,
    buildGenerationRequestBody,
    runBackendGeneration,
    extractGeneratedText,
    getSafeConversationGenerationStatus,
} from './conversation-generation.js';
import { captureConversationLorebook } from '../generation/conversation-lorebook.js';
import { deleteConversationThreads } from './conversation-delete.js';
import { disposalOf, sendLitterboxError } from '../litterbox/disposal.js';
import { updateConversationGroupMembers } from './conversation-group-members.js';
import { acceptConversationAside, acceptConversationSubmission, preflightConversationBindings, shownErrorText } from '../generation/conversation-jobs.js';
import { acceptConversationAsideEvent } from '../generation/conversation-aside-events.js';
import { acceptConversationSchedule, acceptConversationSummary } from '../generation/conversation-maintenance.js';
import { claimConversationPresentations } from '../generation/conversation-effects.js';
import { acceptConversationRewrite } from '../generation/conversation-rewrite.js';
import { acceptConversationSelfie } from '../generation/conversation-selfie.js';
import { conversationPromptKey, recordLastPrompt } from '../scratchpad/last-prompts.js';
import { uiText } from '../../public/scripts/ui-text.js';

const PREFER_REAL_IP_HEADER = getConfigValue('rateLimiting.preferRealIpHeader', false, 'boolean');
const MESSAGE_SEND_RATE_LIMIT = getConfigValue('rateLimiting.conversationMessageSendPoints', 20, 'number');
const MESSAGE_SEND_RATE_DURATION = getConfigValue('rateLimiting.conversationMessageSendDuration', 60, 'number');

const messageSendPoints = MESSAGE_SEND_RATE_LIMIT > 0 ? MESSAGE_SEND_RATE_LIMIT : Number.MAX_SAFE_INTEGER;
const messageSendUserLimiter = new RateLimiterMemory({
    points: messageSendPoints,
    duration: MESSAGE_SEND_RATE_DURATION,
});
const messageSendIpLimiter = new RateLimiterMemory({
    points: messageSendPoints === Number.MAX_SAFE_INTEGER
        ? Number.MAX_SAFE_INTEGER
        : Math.min(Number.MAX_SAFE_INTEGER, messageSendPoints * 5),
    duration: MESSAGE_SEND_RATE_DURATION,
});

const MAX_GENERATED_COMMANDS = 32;
const MAX_GENERATED_COMMAND_LENGTH = 4096;
const STORE_SAVE_PAYLOAD_VALIDATED = Symbol('conversationStoreSavePayloadValidated');

export const router = express.Router();

const CONVERSATION_API_BASE_PATH = '/api/neconyan-conversation';
const CONVERSATION_API_INFO = {
    feature: 'Conversation Mode',
    primaryPath: {
        type: 'browser-client',
        summary: 'The app submits composer sends and reply requests to this router, which saves the user messages and runs generation server-side; the browser only observes and reads the authoritative store.',
        flow: [
            {
                step: 'submit',
                file: 'public/scripts/neconyan-conversation/attachments.js',
                function: 'submitConversationInput',
            },
            {
                step: 'accept',
                file: 'public/scripts/neconyan-conversation/attachments.js',
                function: 'submitAcceptedSend',
            },
            {
                step: 'durable-accept',
                file: 'src/generation/conversation-jobs.js',
                function: 'acceptConversationSubmission',
            },
            {
                step: 'generate-reply',
                file: 'src/generation/conversation-jobs.js',
                function: 'runConversationParticipantJob',
            },
            {
                step: 'observe',
                file: 'public/scripts/neconyan-conversation/native-jobs.js',
                function: 'observeNativeConversationJob',
            },
        ],
        usesRestApiAsPrimaryDriver: true,
    },
    restPath: {
        type: 'json-rest',
        summary: 'The REST API can be driven by JSON clients, but it is not the primary in-app Conversation Mode driver.',
        curlDriven: true,
        basePath: CONVERSATION_API_BASE_PATH,
        endpoints: [
            { method: 'POST', path: '/info', purpose: 'Describe Conversation Mode REST capabilities and caveats.' },
            { method: 'POST', path: '/store/get', purpose: 'Read the Conversation Mode store.' },
            { method: 'POST', path: '/store/save', purpose: 'Replace the Conversation Mode store.' },
            { method: 'POST', path: '/automation/configure', purpose: 'Persist background ownership, timezone and the saved active-connection acknowledgement.' },
            { method: 'POST', path: '/presentation/claim', purpose: 'Claim incoming alerts or narration and acknowledge an observed read boundary.' },
            { method: 'POST', path: '/group/list', purpose: 'List Conversation-owned group DMs for a persona.' },
            { method: 'POST', path: '/group/create', purpose: 'Create a Conversation-owned group DM.' },
            { method: 'POST', path: '/thread/delete', purpose: 'Delete a solo DM thread from the current server copy; a Character Schedule is kept.' },
            { method: 'POST', path: '/group/delete', purpose: 'Delete a Conversation group DM and every member thread for it.' },
            { method: 'POST', path: '/group/members', purpose: 'Add or remove members of a Conversation group DM in place, keeping its history.' },
            { method: 'POST', path: '/thread/get', purpose: 'Read a solo or group DM thread.' },
            { method: 'POST', path: '/thread/save', purpose: 'Replace a solo or group DM thread.' },
            { method: 'POST', path: '/message/append', purpose: 'Append one message without generating a reply.' },
            { method: 'POST', path: '/message/send', purpose: 'Append a user message, generate a reply, and persist both.' },
            { method: 'POST', path: '/reply/submit', purpose: 'Accept a composer send or forced reply, append the user messages durably, and generate server-side.' },
            { method: 'POST', path: '/aside/submit', purpose: 'Accept a Roleplay group aside or solo side DM from a saved source locator and revisions.' },
            { method: 'POST', path: '/aside/event', purpose: 'Report one rendered Roleplay message or one user message that may name a member. The server samples it and chooses the recipient.' },
        ],
    },
    caveats: [
        'Accepted replies, composer sends and automatic messages run server-side after the app persists server ownership. The browser observes job status and reads the authoritative store. WebLLM and browser Kokoro require the page open.',
        'The server worker checks reminders, schedules, idle follow-ups, proactive messages, partner chimes and character chat using saved settings and timezone. Roleplay asides are sampled server-side: /aside/event takes one rendered message and returns the decision, while /aside/submit still accepts a caller that already knows its recipient.',
        'Bracket commands are extracted into reply metadata by accepted replies, which also run image generation, schedule edits, and reminder side effects server-side.',
        'REST callers must provide the backend generation payload shape used by the existing completion endpoints.',
    ],
};

const normalizeGroupRecord = group => normalizeConversationGroupRecord(group, normalizeConversationSettings);

/**
 * The reply for an image refusal (code ROLEPLAY_IMAGE_INPUT): its own words, code and imageIssue, so the page can offer the choice (D11).
 * The words are fixed sentences about image settings. Every other error keeps the reply its route gave it before.
 */
const imageRefusalBody = error => ({ error: error.message, ...imageInputFields(error) });

function sendRouteError(response, error) {
    if (response.headersSent || response.destroyed) {
        return;
    }
    console.error('Conversation REST API route failed', error);
    if (error?.code === 'ROLEPLAY_IMAGE_INPUT') {
        response.status(error.status || 409).send(imageRefusalBody(error));
        return;
    }
    response.status(error?.status || 500).send({ error: error?.apiError || 'conversation_request_failed' });
}

function asyncRoute(handler) {
    return (request, response) => {
        Promise.resolve(handler(request, response)).catch(error => sendRouteError(response, error));
    };
}

async function consumeMessageSendLimit(response, limiter, key) {
    try {
        await limiter.consume(key);
        return true;
    } catch (rateLimitError) {
        retryAfter(response, rateLimitError);
        response.status(429).send({
            error: 'rate_limit_exceeded',
            message: uiText('Too many message send requests. Please wait before trying again.'),
        });
        return false;
    }
}

function getBoundedConversationCommands(commandParts) {
    const boundStrings = values => (Array.isArray(values) ? values : [])
        .slice(0, MAX_GENERATED_COMMANDS)
        .map(value => String(value || '').slice(0, MAX_GENERATED_COMMAND_LENGTH));
    return {
        selfieRequests: boundStrings(commandParts.selfieRequests),
        scheduleUpdates: boundStrings(commandParts.scheduleUpdates),
        reminders: (Array.isArray(commandParts.reminders) ? commandParts.reminders : [])
            .slice(0, MAX_GENERATED_COMMANDS)
            .map(reminder => ({
                delay: String(reminder?.delay || '').slice(0, MAX_GENERATED_COMMAND_LENGTH),
                memo: String(reminder?.memo || '').slice(0, MAX_GENERATED_COMMAND_LENGTH),
            })),
    };
}

function readConversationStore(request, response) {
    const settingsResult = readUserSettingsWithStatus(request);
    if (!settingsResult.ok) {
        response.status(500).send({ error: 'settings_read_failed' });
        return null;
    }
    return {
        settings: settingsResult.data,
        store: ensureConversationStore(settingsResult.data, normalizeGroupRecord),
        missing: Boolean(settingsResult.missing),
    };
}

function readConversationStoreMutation(request, response) {
    const result = readConversationStoreForWrite(request, request.body?.version, normalizeGroupRecord);
    if (!result.ok) {
        response.status(result.status).send(result.body);
        return null;
    }
    return result;
}

function getConversationTarget(request, response) {
    const avatarValidation = validateAvatar(getRequestAvatar(request));
    if (!avatarValidation.valid) {
        response.status(400).send({ error: avatarValidation.error });
        return null;
    }
    const scopeValidation = validateConversationScope(getRequestGroupId(request), getRequestPersonaId(request));
    if (!scopeValidation.valid) {
        response.status(400).send({ error: scopeValidation.error });
        return null;
    }
    return {
        avatar: avatarValidation.avatar,
        groupId: scopeValidation.groupId,
        personaId: scopeValidation.personaId,
    };
}

function authorizeGroupTarget(request, response, store, target) {
    const authorization = authorizeConversationGroup(
        request,
        store,
        target.avatar,
        target.groupId,
        target.personaId,
        normalizeConversationSettings,
    );
    if (authorization.error) {
        response.status(authorization.status || 500).send({ error: authorization.error });
        return null;
    }
    if (!authorization.authorized) {
        response.status(400).send({ error: 'avatar_not_in_group' });
        return null;
    }
    return authorization;
}

function getConversationStorageTarget(store, target, authorization) {
    if (!target.groupId || !authorization?.group) {
        return target;
    }
    const canonical = canonicalizeConversationGroupThread(
        store,
        authorization.group,
        target.groupId,
        target.personaId,
    );
    return canonical?.avatar ? { ...target, avatar: canonical.avatar } : target;
}

function parseConversationThreadInput(input) {
    let parsed;
    try {
        parsed = typeof input === 'string' ? JSON.parse(input) : input;
    } catch {
        return { valid: false, error: 'invalid_messages' };
    }
    if (!Array.isArray(parsed)) {
        return { valid: false, error: 'invalid_messages' };
    }
    const payloadValidation = validateConversationPayload(parsed);
    if (!payloadValidation.valid) {
        return payloadValidation;
    }
    const messages = [];
    const messageIds = new Set();
    for (const message of parsed) {
        const validation = validateConversationMessageInput(message);
        if (!validation.valid) {
            return validation;
        }
        if (messageIds.has(validation.message.id)) {
            return { valid: false, error: 'duplicate_message_id' };
        }
        messageIds.add(validation.message.id);
        messages.push(validation.message);
    }
    return { valid: true, messages: messages.slice(-MAX_THREAD_MESSAGES) };
}

// Routes
router.post('/store/save', (request, response, next) => {
    if (!isObject(request.body)) {
        return next();
    }
    let validation = validateConversationPayload({ ...request.body, store: null });
    if (validation.valid) {
        validation = validateConversationPayload(request.body.store, {
            maxPayloadBytes: MAX_CONVERSATION_STORE_BYTES,
            maxEntries: MAX_CONVERSATION_STORE_ENTRIES,
        });
    }
    if (!validation.valid) {
        return response.status(400).send({ error: validation.error });
    }
    request[STORE_SAVE_PAYLOAD_VALIDATED] = true;
    return next();
});

router.use((request, response, next) => {
    // A tab loaded under one account must not read or write another account's
    // Conversation store after a different sign-in in the same browser.
    const account = request.get('X-Neconyan-Account');
    if (account && account !== request.user?.profile?.handle) {
        return response.status(409).send({ error: 'account_changed' });
    }
    const validation = request[STORE_SAVE_PAYLOAD_VALIDATED]
        ? { valid: true }
        : validateConversationPayload(request.body);
    return validation.valid ? next() : response.status(400).send({ error: validation.error });
});

router.post('/info', (_request, response) => response.send(CONVERSATION_API_INFO));

router.post('/store/get', (request, response) => {
    const context = readConversationStore(request, response);
    if (!context) {
        return;
    }
    const version = getSettingsVersion(context.settings);
    // The store lives in settings, so an unchanged version means an unchanged
    // store. Pages poll this, and a long history makes the body large.
    if (!context.missing && Number.isSafeInteger(request.body?.knownVersion) && request.body.knownVersion === version) {
        return response.send({ unchanged: true, version, settingsMissing: false });
    }
    return response.send({ store: context.store, version, settingsMissing: context.missing });
});

router.post('/store/save', asyncRoute(async (request, response) => {
    const context = readConversationStoreMutation(request, response);
    if (!context) {
        return;
    }
    // The whole-store save carries legacy records forward. A message that is
    // byte-identical to the server's current copy is preserved legacy data and is
    // exempt from the strict id and length rules, so an old unsafe or duplicate id
    // in an unrelated thread cannot block every save. New or edited content is
    // still validated strictly.
    const validation = validateStoreStructure(request.body?.store, { baseline: context.store });
    if (!validation.valid) {
        return response.status(400).send({ error: validation.error, details: validation.keys });
    }

    const incomingSettings = {
        extension_settings: {
            [CONVERSATION_STORE_KEY]: request.body.store,
        },
    };
    const store = ensureConversationStore(incomingSettings, normalizeGroupRecord);
    const saveResult = await saveConversationStore(request, store, request.body.version, { settingsSnapshot: context.snapshot });
    return respondSaveResult(response, saveResult, { store: saveResult.store || store });
}));

/**
 * Switch Conversation background behaviour between browser and server ownership
 * and persist the user's timezone outside general settings, which the browser
 * overwrites wholesale.
 */
router.post('/automation/configure', asyncRoute(async (request, response) => {
    const mode = request.body?.mode;
    if (mode !== 'browser' && mode !== 'server') {
        return response.status(400).send({ error: 'invalid_automation_mode' });
    }
    const timeZone = typeof request.body?.timeZone === 'string' && request.body.timeZone.trim() ? request.body.timeZone.trim() : 'UTC';
    try {
        new Intl.DateTimeFormat('en-GB', { timeZone }).format();
    } catch {
        return response.status(400).send({ error: 'invalid_timezone' });
    }
    const result = readConversationStoreForWrite(request, request.body?.version, normalizeGroupRecord);
    if (!result.ok) {
        return response.status(result.status).send(result.body);
    }
    const acknowledgement = request.body?.acknowledgement;
    if (acknowledgement !== undefined) {
        if (!isObject(acknowledgement) || typeof acknowledgement.account !== 'string' || acknowledgement.account.length > 256
            || !Number.isSafeInteger(acknowledgement.settingsRevision) || acknowledgement.settingsRevision < 0) {
            return response.status(400).send({ error: 'invalid_acknowledgement' });
        }
        if (acknowledgement.account !== request.user.profile.handle) return response.status(409).send({ error: 'account_changed' });
        const settingsRevision = getSettingsRevision(result.settings);
        if (acknowledgement.settingsRevision !== settingsRevision) return response.status(409).send({ error: 'active_settings_ack_stale', settingsRevision });
    }
    result.store.automation = { ...(result.store.automation || {}), mode, timeZone,
        ...(acknowledgement ? { acknowledgement: { account: acknowledgement.account, settingsRevision: acknowledgement.settingsRevision } } : {}) };
    let migratedBranches = 0;
    for (const thread of Object.values(result.store.characters || {})) {
        for (const branch of Object.values(thread.branches || {})) {
            const repaired = repairConversationBranchMessageIds(branch);
            if (!repaired && typeof branch.readThrough === 'string') continue;
            seedConversationReadBoundary(branch);
            migratedBranches++;
        }
    }
    const saveResult = await saveConversationStore(request, result.store, result.version, {
        trustedConversationEffects: true,
        settingsSnapshot: result.snapshot,
    });
    return respondSaveResult(response, saveResult, { automation: saveResult.store?.automation || result.store.automation, migratedBranches });
}));

/**
 * Consume native presentation claims for one branch. The browser may ask only
 * for messages it has observed; the server deletes each claim it reports won,
 * so exactly one tab presents a given message. The observed read boundary never
 * clears unread messages that arrived after the browser's copy.
 */
router.post('/presentation/claim', asyncRoute(async (request, response) => {
    const target = request.body?.target;
    if (!target || typeof target !== 'object' || Array.isArray(target) || !Number.isSafeInteger(target.createdAt) || target.createdAt <= 0) {
        return response.status(400).send({ error: 'invalid_target' });
    }
    const messageIds = request.body?.messageIds;
    const readThrough = request.body?.readThrough;
    if (readThrough !== undefined && (typeof readThrough !== 'string' || !readThrough || readThrough.length > MAX_CONVERSATION_MESSAGE_FIELD_LENGTH)) {
        return response.status(400).send({ error: 'invalid_read_through' });
    }
    if (messageIds !== undefined && (!Array.isArray(messageIds) || messageIds.length > 200
        || messageIds.some(id => typeof id !== 'string' || !id || id.length > MAX_CONVERSATION_MESSAGE_FIELD_LENGTH))) {
        return response.status(400).send({ error: 'invalid_message_ids' });
    }
    try {
        const result = await claimConversationPresentations(request, {
            target,
            messageIds: messageIds || [],
            readThrough,
        });
        return response.send(result);
    } catch (error) {
        if (error?.status === 409) {
            return response.status(409).send(error.body || { error: 'conversation_conflict', recoverable: true });
        }
        throw error;
    }
}));

router.post('/group/list', (request, response) => {
    const scopeValidation = validateConversationScope('', getRequestPersonaId(request));
    if (!scopeValidation.valid) {
        return response.status(400).send({ error: scopeValidation.error });
    }
    const context = readConversationStore(request, response);
    if (!context) {
        return;
    }
    return response.send({
        groups: getConversationGroups(context.store, scopeValidation.personaId, normalizeConversationSettings),
        version: getSettingsVersion(context.settings),
        settingsMissing: context.missing,
    });
});

router.post('/group/create', asyncRoute(async (request, response) => {
    const scopeValidation = validateConversationScope('', getRequestPersonaId(request));
    if (!scopeValidation.valid) {
        return response.status(400).send({ error: scopeValidation.error });
    }
    const personaId = scopeValidation.personaId;
    const members = request.body?.members || request.body?.memberAvatars;
    if (!Array.isArray(members) || members.some(member => !validateAvatar(member).valid)) {
        return response.status(400).send({ error: 'invalid_members' });
    }
    const normalizedMembers = members.map(member => validateAvatar(member).avatar);
    if (new Set(normalizedMembers).size !== normalizedMembers.length) {
        return response.status(400).send({ error: 'duplicate_members' });
    }
    const groupName = request.body?.name;
    const groupAvatarUrl = request.body?.avatar_url ?? request.body?.avatarUrl;
    const groupSettings = request.body?.conversation_settings ?? request.body?.settings;
    if (groupName !== undefined && (typeof groupName !== 'string' || groupName.length > 512)) {
        return response.status(400).send({ error: 'invalid_group_name' });
    }
    if (groupAvatarUrl !== undefined && (typeof groupAvatarUrl !== 'string' || groupAvatarUrl.length > 8192)) {
        return response.status(400).send({ error: 'invalid_group_avatar' });
    }
    if (groupSettings !== undefined && !isObject(groupSettings)) {
        return response.status(400).send({ error: 'invalid_group_settings' });
    }
    const group = createConversationGroupRecord(normalizedMembers, {
        name: groupName,
        avatarUrl: groupAvatarUrl,
        settings: groupSettings,
        personaId,
    }, normalizeConversationSettings);
    if (!group) {
        return response.status(400).send({ error: 'members_required' });
    }

    const context = readConversationStoreMutation(request, response);
    if (!context) {
        return;
    }
    context.store.groups.push(group);

    const saveResult = await saveConversationStore(request, context.store, request.body?.version, { settingsSnapshot: context.snapshot });
    return respondSaveResult(response, saveResult, { group, groups: getConversationGroups(context.store, personaId, normalizeConversationSettings) });
}));

async function sendDeletedThreads(request, response, target) {
    try {
        const result = await deleteConversationThreads(request, { ...target, litterbox: disposalOf(request) === 'litterbox', batch: request.body?.batch });
        return result.ok === false ? response.status(result.status).send(result.body) : response.send(result);
    } catch (error) {
        const refused = sendLitterboxError(response, error);
        if (refused) return refused;
        throw error;
    }
}

router.post('/thread/delete', asyncRoute(async (request, response) => {
    const target = getConversationTarget(request, response);
    if (!target) {
        return;
    }
    if (target.groupId) {
        return response.status(400).send({ error: 'group_delete_required' });
    }
    return sendDeletedThreads(request, response, { avatar: target.avatar, personaId: target.personaId });
}));

router.post('/group/delete', asyncRoute(async (request, response) => {
    const scopeValidation = validateConversationScope(getRequestGroupId(request), getRequestPersonaId(request));
    if (!scopeValidation.valid) {
        return response.status(400).send({ error: scopeValidation.error });
    }
    if (!scopeValidation.groupId) {
        return response.status(400).send({ error: 'group_required' });
    }
    return sendDeletedThreads(request, response, { groupId: scopeValidation.groupId, personaId: scopeValidation.personaId });
}));

router.post('/group/members', asyncRoute(async (request, response) => {
    const scopeValidation = validateConversationScope(getRequestGroupId(request), getRequestPersonaId(request));
    if (!scopeValidation.valid) {
        return response.status(400).send({ error: scopeValidation.error });
    }
    if (!scopeValidation.groupId) {
        return response.status(400).send({ error: 'group_required' });
    }
    const result = await updateConversationGroupMembers(request, {
        groupId: scopeValidation.groupId,
        personaId: scopeValidation.personaId,
        add: request.body?.add,
        remove: request.body?.remove,
        rename: request.body?.rename,
    });
    return result.ok === false ? response.status(result.status).send(result.body) : response.send(result);
}));

router.post('/thread/get', asyncRoute(async (request, response) => {
    const target = getConversationTarget(request, response);
    if (!target) {
        return;
    }

    if (request.body?.create !== undefined && typeof request.body.create !== 'boolean') {
        return response.status(400).send({ error: 'invalid_create' });
    }
    const create = request.body?.create === true;
    const context = create
        ? readConversationStoreMutation(request, response)
        : readConversationStore(request, response);
    if (!context) {
        return;
    }
    const authorization = authorizeGroupTarget(request, response, context.store, target);
    if (!authorization) {
        return;
    }
    const storageTarget = getConversationStorageTarget(context.store, target, authorization);
    const thread = getConversationThreadStore(context.store, storageTarget.avatar, storageTarget.groupId, {
        create,
        personaId: storageTarget.personaId,
    });
    const branch = thread
        ? getActiveConversationBranch(context.store, storageTarget.avatar, storageTarget.groupId, { create: false, personaId: storageTarget.personaId })
        : null;
    if (create) {
        const saveResult = await saveConversationStore(request, context.store, request.body.version, { settingsSnapshot: context.snapshot });
        if (!saveResult.ok) {
            return response.status(saveResult.status || 500).send(saveResult.body || { error: 'save_failed' });
        }
        const savedThread = getConversationThreadStore(saveResult.store, storageTarget.avatar, storageTarget.groupId, {
            create: false,
            personaId: storageTarget.personaId,
        });
        const savedBranch = savedThread
            ? getActiveConversationBranch(saveResult.store, storageTarget.avatar, storageTarget.groupId, { create: false, personaId: storageTarget.personaId })
            : null;
        return response.send({
            threadKey: getConversationThreadKey(storageTarget.avatar, storageTarget.groupId, storageTarget.personaId),
            thread: savedThread,
            branch: savedBranch,
            messages: savedBranch?.messages || [],
            version: saveResult.version,
            settingsMissing: context.missing,
        });
    }
    return response.send({
        threadKey: getConversationThreadKey(storageTarget.avatar, storageTarget.groupId, storageTarget.personaId),
        thread,
        branch,
        messages: branch?.messages || [],
        version: getSettingsVersion(context.settings),
        settingsMissing: context.missing,
    });
}));

router.post('/thread/save', asyncRoute(async (request, response) => {
    const target = getConversationTarget(request, response);
    if (!target) {
        return;
    }
    if (!Array.isArray(request.body?.messages) && typeof request.body?.messages !== 'string') {
        return response.status(400).send({ error: 'messages_required' });
    }
    const parsedMessages = parseConversationThreadInput(request.body.messages);
    if (!parsedMessages.valid) {
        return response.status(400).send({ error: parsedMessages.error });
    }

    const context = readConversationStoreMutation(request, response);
    if (!context) {
        return;
    }
    const authorization = authorizeGroupTarget(request, response, context.store, target);
    if (!authorization) {
        return;
    }
    const storageTarget = getConversationStorageTarget(context.store, target, authorization);
    const branch = getActiveConversationBranch(context.store, storageTarget.avatar, storageTarget.groupId, {
        create: true,
        personaId: storageTarget.personaId,
    });
    branch.messages = parsedMessages.messages;
    refreshBranchPreview(branch);

    const saveResult = await saveConversationStore(request, context.store, request.body.version, { settingsSnapshot: context.snapshot });
    return respondSaveResult(response, saveResult, {
        threadKey: getConversationThreadKey(storageTarget.avatar, storageTarget.groupId, storageTarget.personaId),
        branch,
        messages: branch.messages,
    });
}));

router.post('/message/append', asyncRoute(async (request, response) => {
    const target = getConversationTarget(request, response);
    if (!target) {
        return;
    }
    const incomingMessage = getIncomingMessage(request.body);
    const messageValidation = validateConversationMessageInput(incomingMessage);
    if (!messageValidation.valid) {
        return response.status(400).send({ error: messageValidation.error });
    }
    const fallbackName = request.body?.name ?? request.body?.userName ?? 'User';
    if (typeof fallbackName !== 'string' || !fallbackName.trim() || fallbackName.length > 512) {
        return response.status(400).send({ error: 'invalid_message_name' });
    }

    const context = readConversationStoreMutation(request, response);
    if (!context) {
        return;
    }
    const authorization = authorizeGroupTarget(request, response, context.store, target);
    if (!authorization) {
        return;
    }
    const storageTarget = getConversationStorageTarget(context.store, target, authorization);
    if (hasConversationMessageId(context.store, storageTarget.avatar, incomingMessage.id, {
        groupId: storageTarget.groupId,
        personaId: storageTarget.personaId,
    })) {
        return response.status(400).send({ error: 'duplicate_message_id' });
    }
    const message = appendConversationMessage(context.store, storageTarget.avatar, incomingMessage, {
        groupId: storageTarget.groupId,
        personaId: storageTarget.personaId,
        fallback: { role: request.body?.role || 'user', name: fallbackName.trim() },
    });
    if (!message) {
        return response.status(400).send({ error: 'message_required' });
    }

    const branch = getActiveConversationBranch(context.store, storageTarget.avatar, storageTarget.groupId, {
        create: false,
        personaId: storageTarget.personaId,
    });
    const saveResult = await saveConversationStore(request, context.store, request.body.version, {
        trustedConversationAppend: true,
        settingsSnapshot: context.snapshot,
    });
    return respondSaveResult(response, saveResult, {
        threadKey: getConversationThreadKey(storageTarget.avatar, storageTarget.groupId, storageTarget.personaId),
        message,
        branch,
        messages: branch?.messages || [],
    });
}));

router.post('/binding/generate', (_request, response) => response.status(409).send({ error: 'NATIVE_OPERATION_REQUIRED',
    code: 'NATIVE_OPERATION_REQUIRED', message: 'Page-owned Conversation generation was retired. Use the native reply, rewrite or selfie jobs.' }));

router.post('/binding/preflight', asyncRoute(async (request, response) => {
    try {
        return response.send(await preflightConversationBindings(request, request.body || {}));
    } catch (error) {
        const needsAcknowledgement = error.apiError === 'active_settings_ack_required';
        if (error.apiError === 'automation_server_owned') return response.status(409).send({ error: error.apiError, message: error.message });
        if (error.code === 'ROLEPLAY_IMAGE_INPUT') return response.status(error.status || 409).send(imageRefusalBody(error));
        return response.status(error.status || 500).send({
            error: needsAcknowledgement ? error.apiError : 'connection_binding_invalid',
            message: needsAcknowledgement ? 'Save the active connection settings before generating a reply.'
                : uiText('The saved connection is unavailable or has changed. Check its provider, model, presets and saved key, then try again.'),
        });
    }
}));

router.post('/reply/submit', asyncRoute(async (request, response) => {
    if (!await consumeMessageSendLimit(response, messageSendIpLimiter, getIpAddress(request, PREFER_REAL_IP_HEADER))) return;
    if (!await consumeMessageSendLimit(response, messageSendUserLimiter, request.user.profile.handle)) return;
    try {
        const accepted = await acceptConversationSubmission(request, request.body || {});
        return response.status(accepted.created ? 202 : 200).send(accepted);
    } catch (error) {
        if (!(error?.status >= 400 && error.status < 500) || error.code === 'ROLEPLAY_IMAGE_INPUT') throw error;
        // A refusal says why, as the rewrite and selfie routes do. A server fault still sends only its code.
        return response.status(error.status).send({ error: error.apiError || 'conversation_request_failed',
            message: shownErrorText(request.user.directories, error, uiText('The Conversation reply could not be sent.')) });
    }
}));

router.post('/aside/submit', asyncRoute(async (request, response) => {
    if (!await consumeMessageSendLimit(response, messageSendIpLimiter, getIpAddress(request, PREFER_REAL_IP_HEADER))) return;
    if (!await consumeMessageSendLimit(response, messageSendUserLimiter, request.user.profile.handle)) return;
    const accepted = await acceptConversationAside(request, request.body || {});
    return response.status(accepted.created ? 202 : 200).send(accepted);
}));

/**
 * One rendered Roleplay message, or one user message that may name a member. The
 * server samples it and chooses the recipient; the page is told the decision so
 * it never repeats the event. The recipient-shaped submission above stays for a
 * caller that already knows who it is asking.
 */
router.post('/aside/event', asyncRoute(async (request, response) => {
    if (!await consumeMessageSendLimit(response, messageSendIpLimiter, getIpAddress(request, PREFER_REAL_IP_HEADER))) return;
    if (!await consumeMessageSendLimit(response, messageSendUserLimiter, request.user.profile.handle)) return;
    const decided = await acceptConversationAsideEvent(request, request.body || {});
    return response.status(decided.accepted ? 202 : 200).send(decided);
}));

router.post('/summary/submit', asyncRoute(async (request, response) => {
    const accepted = await acceptConversationSummary(request, request.body || {});
    return response.status(accepted.created ? 202 : 200).send(accepted);
}));

router.post('/schedule/submit', asyncRoute(async (request, response) => {
    const accepted = await acceptConversationSchedule(request, request.body || {});
    return response.status(accepted.created ? 202 : 200).send(accepted);
}));

router.post('/rewrite/submit', asyncRoute(async (request, response) => {
    if (!await consumeMessageSendLimit(response, messageSendIpLimiter, getIpAddress(request, PREFER_REAL_IP_HEADER))) return;
    if (!await consumeMessageSendLimit(response, messageSendUserLimiter, request.user.profile.handle)) return;
    try {
        const accepted = await acceptConversationRewrite(request, request.body || {});
        return response.status(accepted.created ? 202 : 200).send(accepted);
    } catch (error) {
        if (error?.status >= 400 && error.status < 500) return response.status(error.status).send({ error: error.apiError || 'rewrite_rejected', message: error.message, ...imageInputFields(error) });
        throw error;
    }
}));

/**
 * Scan lorebooks for a prompt the page builds itself (Regenerate): the Lorebook Override book, or with no override the
 * speaking card's linked lorebooks. The server owns the scanner and the book files.
 */
router.post('/lorebook/scan', asyncRoute(async (request, response) => {
    const body = request.body || {};
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const avatar = typeof body.avatar === 'string' ? body.avatar : '';
    if (!name && !avatar) return response.send({ lorebook: null });
    const messages = (Array.isArray(body.messages) ? body.messages : []).slice(-64)
        .map(message => ({ name: String(message?.name ?? '').slice(0, 200), mes: String(message?.mes ?? '') }));
    let character = {};
    try {
        character = await getCharacterData(request, avatar, { allowOverride: false });
    } catch {
        character = {};
    }
    const maxContext = Number(body.maxContext);
    const lorebook = await captureConversationLorebook({
        directories: request.user.directories,
        name,
        messages,
        userName: String(body.userName || 'User').slice(0, 200),
        character,
        avatar,
        maxContext: Number.isFinite(maxContext) ? Math.floor(maxContext) : undefined,
    });
    return response.send({ lorebook });
}));

router.post('/selfie/submit', asyncRoute(async (request, response) => {
    if (!await consumeMessageSendLimit(response, messageSendIpLimiter, getIpAddress(request, PREFER_REAL_IP_HEADER))) return;
    if (!await consumeMessageSendLimit(response, messageSendUserLimiter, request.user.profile.handle)) return;
    try {
        const accepted = await acceptConversationSelfie(request, request.body || {});
        return response.status(accepted.created ? 202 : 200).send(accepted);
    } catch (error) {
        if (error?.status >= 400 && error.status < 500) return response.status(error.status).send({ error: error.apiError || 'selfie_rejected', message: error.message, ...imageInputFields(error) });
        throw error;
    }
}));

router.post('/message/send', asyncRoute(async (request, response) => {
    const ip = getIpAddress(request, PREFER_REAL_IP_HEADER);
    if (!await consumeMessageSendLimit(response, messageSendIpLimiter, ip)) {
        return;
    }

    const target = getConversationTarget(request, response);
    if (!target) {
        return;
    }

    const generationValidation = validateGenerationPayload(request.body?.generation);
    if (!generationValidation.valid) {
        return response.status(400).send({ error: generationValidation.error });
    }

    const characterValidation = validateCharacterOverride(request.body?.character);
    if (!characterValidation.valid) {
        return response.status(400).send({ error: characterValidation.error });
    }

    const incomingMessage = getIncomingMessage(request.body, 'user');
    const messageValidation = validateConversationMessageInput(incomingMessage, { requiredRole: 'user' });
    if (!messageValidation.valid) {
        return response.status(400).send({ error: messageValidation.error });
    }

    const requestedUserName = request.body?.userName ?? request.body?.user_name ?? request.body?.name ?? 'User';
    if (typeof requestedUserName !== 'string' || !requestedUserName.trim() || requestedUserName.length > 512) {
        return response.status(400).send({ error: 'invalid_user_name' });
    }
    const userName = requestedUserName.trim();
    if (request.body?.directive !== undefined && (typeof request.body.directive !== 'string' || request.body.directive.length > 256 * 1024)) {
        return response.status(400).send({ error: 'invalid_directive' });
    }
    if (request.body?.settings !== undefined && !isObject(request.body.settings)) {
        return response.status(400).send({ error: 'invalid_settings' });
    }

    const context = readConversationStoreMutation(request, response);
    if (!context) {
        return;
    }
    const groupAuthorization = authorizeGroupTarget(request, response, context.store, target);
    if (!groupAuthorization) {
        return;
    }
    const storageTarget = getConversationStorageTarget(context.store, target, groupAuthorization);
    if (request.body?.branchId !== undefined) {
        const branchId = String(request.body.branchId || '').trim();
        const threadStore = getConversationThreadStore(context.store, storageTarget.avatar, storageTarget.groupId, {
            create: branchId === 'main',
            personaId: storageTarget.personaId,
        });
        if (!branchId || !threadStore?.branches?.[branchId]) {
            return response.status(404).send({ error: 'branch_not_found' });
        }
        threadStore.activeBranchId = branchId;
    }
    const reuseLastUser = request.body?.reuseLastUser === true;
    const existingBranch = reuseLastUser
        ? getActiveConversationBranch(context.store, storageTarget.avatar, storageTarget.groupId, {
            create: false,
            personaId: storageTarget.personaId,
        })
        : null;
    const existingUserMessage = reuseLastUser
        ? [...(existingBranch?.messages || [])].reverse().find(message => message.role === 'user')
        : null;
    if (reuseLastUser && !existingUserMessage) {
        return response.status(400).send({ error: 'message_required' });
    }
    if (!reuseLastUser && hasConversationMessageId(context.store, storageTarget.avatar, incomingMessage.id, {
        groupId: storageTarget.groupId,
        personaId: storageTarget.personaId,
    })) {
        return response.status(400).send({ error: 'duplicate_message_id' });
    }

    const userHandle = String(
        request.user?.profile?.handle
        || request.user?.handle
        || request.user?.profile?.name
        || request.user?.directories?.root
        || 'unknown-user',
    );
    if (!await consumeMessageSendLimit(response, messageSendUserLimiter, userHandle)) {
        return;
    }

    const cancellationController = new AbortController();
    const cancellation = abortOnRequestClose(request, cancellationController, response);
    if (!request.resumableGeneration && (request.aborted || request.readableAborted || response.destroyed)) {
        cancellation.abort('pre-generation');
    }
    const userMessage = reuseLastUser
        ? existingUserMessage
        : appendConversationMessage(context.store, storageTarget.avatar, { ...incomingMessage, role: 'user' }, {
            groupId: storageTarget.groupId,
            personaId: storageTarget.personaId,
            fallback: { role: 'user', name: userName },
        });
    if (!userMessage) {
        cancellation.cleanup();
        return response.status(400).send({ error: 'message_required' });
    }

    try {
        const settings = getConversationSettings(
            request,
            context.store,
            storageTarget.avatar,
            storageTarget.groupId,
            request.body.settings,
            { personaId: storageTarget.personaId },
        );
        const character = await getCharacterData(request, target.avatar);
        const participantNames = await getConversationGroupParticipantNames(request, groupAuthorization.group, {
            avatar: target.avatar,
            character,
        });
        const branch = JSON.parse(JSON.stringify(getActiveConversationBranch(context.store, storageTarget.avatar, storageTarget.groupId, {
            create: true,
            personaId: storageTarget.personaId,
        })));
        const originalMessages = JSON.stringify(branch.messages);
        const replacesReply = reuseLastUser && branch.messages.at(-1)?.role === 'character';
        if (replacesReply) {
            branch.messages.pop();
        }
        const directive = getDefaultDirective(request.body);
        const promptMessages = await buildConversationPromptMessages(branch.messages, directive, character.name || 'Character', {
            groupId: target.groupId,
            userName,
            signal: cancellationController.signal,
            userDirectories: request.user.directories,
        });
        const generationSettings = request.body.generation?.payload || request.body.generation?.body || request.body.generation;
        const contextLimit = Number(generationSettings?.max_context ?? generationSettings?.openai_max_context ?? generationSettings?.context_length);
        const inputLimit = contextLimit - Number(generationSettings?.max_completion_tokens ?? generationSettings?.max_tokens ?? settings.reply_max_tokens);
        const lorebook = await captureConversationLorebook({
            directories: request.user.directories,
            name: settings.lorebook_override,
            messages: branch.messages,
            userName,
            character,
            avatar: target.avatar,
            maxContext: Math.floor(inputLimit),
        });
        let systemPrompt = buildConversationSystemPrompt({
            settings,
            character,
            userName,
            groupId: target.groupId,
            branch,
            participantNames,
            context: { lorebook },
        });
        const knowledge = await buildAssistantKnowledge({ character, messages: branch.messages,
            maxTokens: getAssistantKnowledgeBudget(Number.isFinite(contextLimit) && contextLimit > 0 ? contextLimit : undefined) });
        if (knowledge.text) systemPrompt += '\n\n' + knowledge.text;
        const { backend, payload } = buildGenerationRequestBody(
            request.body.generation,
            systemPrompt,
            promptMessages,
            settings.reply_max_tokens,
        );

        // Save the user's message before waiting for the provider; keep the old reply during regeneration.
        if (cancellationController.signal.aborted) return;
        const pendingSave = await saveConversationStore(request, context.store, context.version, {
            trustedConversationAppend: true,
            settingsSnapshot: context.snapshot,
        });
        if (!pendingSave.ok) return response.status(pendingSave.status).send(pendingSave.body);
        const retryState = { version: pendingSave.version, userMessage, reuseLastUser: true };

        recordLastPrompt(request.user?.directories, [conversationPromptKey({ ...storageTarget, branchId: branch.id })], {
            prompt: Array.isArray(payload.messages) ? payload.messages : payload.prompt,
            mode: 'conversation',
            api: backend === 'text' ? 'textgenerationwebui' : 'openai',
            backend: payload.chat_completion_source || payload.api_type || '',
            model: payload.model,
            speaker: character?.name,
            contextLimit: Number(generationSettings?.max_context ?? generationSettings?.openai_max_context ?? generationSettings?.context_length) || 0,
        });
        request.usageLabel = { feature: 'Conversation' };
        let generationResponse;
        try {
            generationResponse = await runBackendGeneration(request, backend, payload, { signal: cancellationController.signal });
        } catch (error) {
            if (cancellationController.signal.aborted && response.destroyed) {
                return;
            }
            const sanitizedDetail = typeof error.body === 'object' && error.body
                ? { error: error.body.error || 'unknown', message: error.body.message }
                : String(error.message || 'generation failed').slice(0, 500);

            return response.status(getSafeConversationGenerationStatus(error.status)).send({
                error: 'generation_failed',
                detail: sanitizedDetail,
                ...retryState,
            });
        }

        const rawReplyText = extractGeneratedText(generationResponse);
        if (rawReplyText.length > MAX_CONVERSATION_MESSAGE_TEXT_LENGTH) {
            return response.status(502).send({
                error: 'generation_too_large',
                detail: uiText('Model response exceeded the Conversation message limit'),
                ...retryState,
            });
        }
        const commandParts = extractCharacterReplyCommandParts(rawReplyText, settings);
        const conversationCommands = getBoundedConversationCommands(commandParts);
        const replyText = normalizeConversationOutputText(commandParts.text);
        if (!replyText) {
            return response.status(502).send({
                error: 'empty_generation',
                detail: uiText('Model returned empty response'),
                ...retryState,
            });
        }
        if (cancellationController.signal.aborted) {
            return;
        }

        const userReplyReference = buildConversationMessageReplyReference(userMessage);
        const replyMessage = createConversationMessage({
            role: 'character',
            name: character.name || 'Character',
            mes: replyText,
            extra: {
                ...(userReplyReference ? { conversation_reply_to: userReplyReference } : {}),
                conversation_commands: conversationCommands,
            },
        });
        if (!replyMessage) {
            const error = new Error('Failed to append generated reply');
            error.apiError = 'invalid_generation_message';
            throw error;
        }

        const latest = readUserSettingsWithStatus(request);
        if (!latest.ok) return response.status(500).send({ error: 'settings_read_failed' });
        const latestVersion = getSettingsVersion(latest.data);
        const latestStore = ensureConversationStore(latest.data, normalizeGroupRecord);
        const threadKey = getConversationThreadKey(storageTarget.avatar, storageTarget.groupId, storageTarget.personaId);
        const savedBranch = latestStore.characters[threadKey]?.branches?.[branch.id];
        if (!savedBranch || savedBranch.createdAt !== branch.createdAt || JSON.stringify(savedBranch.messages) !== originalMessages) {
            return response.status(409).send({ error: 'settings_conflict', version: latestVersion });
        }
        // Only replace this unchanged branch's messages, preserving concurrent settings and other threads.
        savedBranch.messages = [...branch.messages, replyMessage].slice(-MAX_THREAD_MESSAGES);
        refreshBranchPreview(savedBranch);
        const saveResult = await saveConversationStore(request, latestStore, latestVersion, { trustedConversationAppend: !replacesReply });
        if (!saveResult.ok) {
            return response.status(saveResult.status).send(saveResult.body);
        }
        return response.send({
            threadKey: getConversationThreadKey(storageTarget.avatar, storageTarget.groupId, storageTarget.personaId),
            userMessage,
            replyMessage,
            branch: savedBranch,
            messages: savedBranch?.messages || [],
            generation: request.body.includeGeneration ? generationResponse : undefined,
            prompt: request.body.includePrompt ? { systemPrompt, messages: promptMessages } : undefined,
            version: saveResult.version,
        });
    } finally {
        cancellation.cleanup();
    }
}));
