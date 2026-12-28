import { saveBlockedContinuationProof } from './blocked-output-proof.js';
import { messageAutomaticGenerationSuppressed } from '../../public/scripts/generation-outcome.js';
import { roleplayError, roleplayHash } from '../roleplay-store.js';
import { captureRoleplayStorageSourceFromSavedChatLocked, captureRoleplayStorageSourceLocked, followRoleplaySourceLocked } from './roleplay-source.js';
import { roleplayChatFollowHash } from './roleplay-chat-follow.js';
import { captureRoleplayWorldInfo } from './world-info.js';
import { getChatProfileContextLimit, resolveGenerationProfile } from './profiles.js';
import { admittedRoleplayChatLocator, admitRoleplayJob, previewRoleplayWorkflowEffect, readRoleplayJobResult, roleplayHidingModels } from '../roleplay-jobs.js';
import { roleplayNativeHost } from '../endpoints/chats.js';
import { cleanupRoleplayReceiptsLocked, commitSingleChatWriteLocked, roleplayChatWriteIdentity,
    roleplayChatWriteProgressLocked, settleRoleplayChatWriteLocked } from '../roleplay-lifecycle.js';
import { attachOwnedChild, getJob, releaseChildJobs, setJobResume, updateJob } from '../jobs/store.js';
import { readArtifact, writeArtifact } from '../jobs/artifacts.js';
import { saveRoleplayPromptContributions, validateRoleplayToolHistory } from './roleplay-contributions.js';
import { admitBoundModelToolCall, readBoundModelToolResult, releaseBoundModelToolCall } from './roleplay-tool-dispatch.js';
import { attachQigToolImages, qigToolResultImages } from './quick-image-gen-tool-media.js';
import { toolCallMessage } from './tool-call-replay.js';
import { QIG_FUNCTION_TOOL_NAME, qigFunctionToolResultText } from '../../public/scripts/extensions/quick-image-gen/lib/function-tool.js';
import { admitNativeMediaJob, finishNativeMediaJob, withNativeMediaReceipt } from './media-jobs.js';
import { readRoleplayWorkflowRecords, writeRoleplayWorkflowRecords } from './roleplay-workflow-records.js';
import { captureWorkflowToolLineage } from './roleplay-workflow-lineage.js';
import { captureRoleplaySourceLocked, readRoleplayChat } from './roleplay-source.js';
import { captureRoleplayWorkflowPolicy, decideRoleplayWorkflowCandidate } from './roleplay-workflow-policy.js';
import { captureRoleplayGroupSpeakers } from './roleplay-workflow-groups.js';
import { recordGroupReplyHearing } from './roleplay-group-scene.js';
import { addWorkflowAlternatives, collectWorkflowAlternatives } from './roleplay-workflow-alternatives.js';
import { captureRoleplayWorkflowCapacity, MAX_WORKFLOW_CHAT_BYTES } from './roleplay-workflow-capacity.js';
import { assertRoleplayNamedWorkflow, ROLEPLAY_WORKFLOW_NAMES, roleplayWorkflowContributions, roleplayWorkflowResultFacts } from './roleplay-workflow-named.js';
import { roleplayEffectTrigger } from './roleplay-prompt.js';
import { registerHandler } from '../jobs/runner.js';
import { releaseStoppedRoleplayWorkflow } from './roleplay-workflow-cancellation.js';
import { roleplayAgentsFailed, roleplayAgentsStopped } from './roleplay-agent-stop.js';
import { preserveRoleplayWorkflowReply, recordWorkflowReplyText } from './roleplay-kept-reply.js';
import { applyOverflowHiding, prepareAutomaticHiding } from '../mewmory/hiding.js';
import { uiText } from '../../public/scripts/ui-text.js';
import { formatLocaleSlots } from '../../public/scripts/localization-format.js';

const error = (message, code = 'ROLEPLAY_WORKFLOW_RECOVERY') => roleplayError(code, message, 409);
const CHILD = 'roleplay-workflow-child';
const FINAL = 'roleplay-workflow-final';
const MAX_TURNS = 16;
/** The accepted ceiling for one Roleplay workflow reply, aligned with the execution guard. */
export const MAX_WORKFLOW_TOKENS = 64000;
const childKey = turn => turn === 0 ? CHILD : `${CHILD}:${turn}`;
const historyKey = turn => `roleplay-workflow-history:${turn}`;
const decisionKey = turn => `roleplay-workflow-decision:${turn}`;
const speakerKey = index => `roleplay-workflow-speaker:${index}`;

// Tool-only turns do not run Companions. Without automatic retries, each speaker
// produces at most one text candidate, while all sixteen model turns remain reserved.
const companionTurnLimit = (group, automatic) => automatic?.swipe?.enabled || automatic?.continuation?.enabled
    ? MAX_TURNS : group?.speakers?.length ?? 1;

export function captureRoleplayWorkflowRequest(base, account, source, { avatar, binding, maxTokens = 128,
    effect = 'append', named = null, forcedAvatars, selectedSpeakerAvatar, random, generationId,
    bundledMacros = null, browserMacros = null, mewmoryCatchUpOverride, directorReason } = {}) {
    if (mewmoryCatchUpOverride !== undefined && mewmoryCatchUpOverride !== 'reply') throw error('Invalid memory catch-up choice.', 'ROLEPLAY_WORKFLOW_INVALID');
    if (named) {
        assertRoleplayNamedWorkflow(named);
        effect = named.effect;
    }
    if (named && source.locator.group) throw error('A named workflow answers one speaker, not a group turn.', 'ROLEPLAY_WORKFLOW_INVALID');
    if (!['append', 'continue', 'swipe', 'alternative', 'replace'].includes(effect)
        || !Number.isSafeInteger(maxTokens) || maxTokens < 1 || maxTokens > MAX_WORKFLOW_TOKENS || !binding?.fingerprint) {
        throw error('The saved workflow selection is invalid.', 'ROLEPLAY_WORKFLOW_INVALID');
    }
    const contextLimit = getChatProfileContextLimit(base.directories, binding);
    if (!Number.isSafeInteger(contextLimit) || contextLimit <= maxTokens + 128) {
        throw error('The saved workflow model needs a bound context limit.', 'ROLEPLAY_WORKFLOW_INVALID');
    }
    const group = source.locator.group ? captureRoleplayGroupSpeakers(base, account, source,
        { effect, forcedAvatars, selectedSpeakerAvatar, random, generationId, directorReason }) : null;
    if (group && group.speakers.length > MAX_TURNS) throw error('The saved group needs more bounded speaker turns.', 'ROLEPLAY_WORKFLOW_CAPACITY');
    // The prompt is built in the chat's format, so a member's profile must be the same kind of API.
    const chatKind = { chat: 'Chat Completion', text: 'Text Completion' }[binding.backend || 'chat'];
    for (const speaker of group?.speakers.filter(item => item.connection) ?? []) {
        if (!chatKind) {
            throw error(formatLocaleSlots(uiText('${0} has their own connection profile, which needs the chat on Chat Completion or Text Completion. Switch the chat\'s API or pick the chat\'s connection for this member.'), speaker.name), 'ROLEPLAY_WORKFLOW_INVALID');
        }
        const ownKind = speaker.connection.backend === 'text' ? 'Text Completion' : 'Chat Completion';
        if (ownKind !== chatKind) {
            throw error(formatLocaleSlots(uiText('${0}\'s connection profile uses ${1}, but the chat uses ${2}. Pick a ${3} profile for this member or switch the chat\'s API.'), speaker.name, ownKind, chatKind, chatKind), 'ROLEPLAY_WORKFLOW_INVALID');
        }
    }
    const selectedAvatar = group?.speakers[0]?.avatar ?? avatar;
    if (source.locator.group ? avatar && avatar !== selectedAvatar : avatar !== source.locator.avatar) {
        throw error('The selected speaker differs from the protected source.', 'ROLEPLAY_WORKFLOW_INVALID');
    }
    const options = { maxContext: contextLimit - maxTokens, trigger: roleplayEffectTrigger(effect),
        promptEffect: effect, serverPrompt: true, mediaPolicyVersion: 1, mediaBinding: binding };
    const speakers = group?.speakers.map((speaker, index) => ({ ...speaker,
        worldInfo: captureRoleplayWorldInfo(base, account, source, { ...options, avatar: speaker.avatar, bundledMacros, browserMacros,
            groupHears: speaker.hears ?? null, groupTurn: roleplayGroupTurn(group.speakers, index, group.directorReason) }) }));
    const worldInfo = speakers?.[0]?.worldInfo ?? captureRoleplayWorldInfo(base, account, source,
        { ...options, avatar: selectedAvatar, bundledMacros, browserMacros });
    // Story, Guided and Deep Swipe ask for one specific generation, so only the plain
    // controls capture the automatic policy that keeps a whole turn running.
    const automatic = named && !ROLEPLAY_WORKFLOW_NAMES[named.name].automatic ? null
        : captureRoleplayWorkflowPolicy(base, account, source, worldInfo, { backend: binding.backend === 'text' ? 'text' : 'chat' });
    const companionBytes = Math.max(worldInfo.companionCapacity?.requiredBytes ?? 0,
        ...(speakers?.map(speaker => speaker.worldInfo.companionCapacity?.requiredBytes ?? 0) ?? []));
    const capacity = captureRoleplayWorkflowCapacity(base, account, source,
        { companionBytes, companionTurns: companionTurnLimit(group, automatic) });
    const stream = (!binding.backend || binding.backend === 'chat')
        && resolveGenerationProfile(base.directories, binding).active?.stream_openai === true;
    return { version: 1, avatar: selectedAvatar, effect, binding, maxTokens, worldInfo, stream,
        ...(mewmoryCatchUpOverride ? { mewmoryCatchUpOverride } : {}),
        capacity,
        ...(named ? { named } : {}),
        ...(group ? { group: { ...group, speakers } } : {}),
        ...(automatic ? { automatic } : {}) };
}

/** What {{speakers}}, {{nextSpeaker}}, {{whisperTargets}} and {{directorReason}} read for one speaker of a server group turn. */
function roleplayGroupTurn(speakers, index, directorReason) {
    return { speakers: speakers.map(speaker => speaker.name), index, whisperTargets: speakers[index].whisper ?? [],
        ...(speakers[index].narrator ? { narrator: true } : {}), ...(directorReason ? { directorReason } : {}) };
}

export function admitRoleplayWorkflowJob(base, account, { operationKey, source, request }) {
    if (request?.version !== 1 || !['append', 'continue', 'swipe', 'alternative', 'replace'].includes(request.effect)
        || (request.mewmoryCatchUpOverride !== undefined && request.mewmoryCatchUpOverride !== 'reply')
        || !request.worldInfo || roleplayHash(request.worldInfo.source) !== roleplayHash(source)
        || !request.capacity || request.capacity.hash !== roleplayHash(Object.fromEntries(
        Object.entries(request.capacity).filter(([key]) => key !== 'hash')))
        || request.capacity.version !== 1 || request.capacity.maxTurns !== MAX_TURNS
        || request.capacity.limitBytes !== MAX_WORKFLOW_CHAT_BYTES
        || request.capacity.companionTurns !== companionTurnLimit(request.group, request.automatic)
        || request.capacity.companionBytes !== Math.max(request.worldInfo.companionCapacity?.requiredBytes ?? 0,
            ...(request.group?.speakers?.map(speaker => speaker.worldInfo?.companionCapacity?.requiredBytes ?? 0) ?? []))
        || request.capacity.sourceHash !== roleplayHash(source)
        || request.capacity.accountId !== account.accountId || request.capacity.dataEpoch !== account.dataEpoch
        || Boolean(request.group) !== Boolean(source.locator.group)
        || request.group && (request.group.sourceHash !== roleplayHash(source)
            || request.group.speakers?.[0]?.avatar !== request.avatar
            || request.group.speakers.length > MAX_TURNS || request.group.speakers.some((speaker, index) => !speaker.worldInfo
                || roleplayHash(speaker.worldInfo.source) !== roleplayHash(source)
                || (speaker.worldInfo.groupHears ?? null) !== (speaker.hears ?? null)
                || Object.hasOwn(speaker.worldInfo, 'groupTurn')
                    && roleplayHash(speaker.worldInfo.groupTurn) !== roleplayHash(roleplayGroupTurn(request.group.speakers, index, request.group.directorReason)))
            || request.group.hash !== roleplayHash({ version: request.group.version, groupId: request.group.groupId,
                sourceHash: request.group.sourceHash, generationId: request.group.generationId,
                speakers: request.group.speakers.map(({ worldInfo: _worldInfo, ...speaker }) => speaker), strategy: request.group.strategy,
                ...(Object.hasOwn(request.group, 'directorReason') ? { directorReason: request.group.directorReason } : {}) }))) {
        throw error('The saved workflow request changed before admission.', 'ROLEPLAY_WORKFLOW_INVALID');
    }
    if (roleplayHash(captureRoleplayWorkflowCapacity(base, account, source,
        { companionBytes: request.capacity.companionBytes, companionTurns: request.capacity.companionTurns })) !== roleplayHash(request.capacity)) {
        throw error('The saved workflow chat capacity changed before admission.', 'ROLEPLAY_WORKFLOW_INVALID');
    }
    if (request.named !== undefined) {
        if (request.group) throw error('A named workflow answers one speaker, not a group turn.', 'ROLEPLAY_WORKFLOW_INVALID');
        assertRoleplayNamedWorkflow(request.named, { effect: request.effect });
        if (request.automatic && !ROLEPLAY_WORKFLOW_NAMES[request.named.name].automatic) {
            throw error('This named workflow runs one bounded model turn.', 'ROLEPLAY_WORKFLOW_INVALID');
        }
    }
    try {
        return admitNativeMediaJob(base, account, { operationKey, source, kind: 'roleplay-workflow', request,
            target: { kind: 'chat', id: source.instanceId }, releaseStoppedTarget: releaseStoppedRoleplayWorkflow(base) });
    } catch (cause) {
        if (cause?.code !== 'MEDIA_TARGET_BUSY') throw cause;
        throw roleplayError('MEDIA_TARGET_BUSY', uiText('Another reply for this chat is still being written. Wait for it to finish, then send again.'), 409);
    }
}

function root(context) {
    const job = getJob(context.directories, context.job.id);
    if (!job || job.type !== 'media.roleplay-workflow' || job.owner !== context.owner || job.cancellation?.requested
        || job.intent?.request?.version !== 1 || job.intent?.source?.instanceId !== job.intent?.target?.id) {
        throw error('The saved workflow needs its original account and intent.');
    }
    return job;
}

function blockedCandidate(chosen) {
    const output = chosen?.candidate?.output;
    return messageAutomaticGenerationSuppressed(output?.message ?? output?.messages?.[0] ?? output);
}

async function prepareWorkflowHiding(context, job, chosen) {
    if (blockedCandidate(chosen)) return null;
    const locator = admittedRoleplayChatLocator({ owner: context.owner, directories: context.directories }, job.intent.media, job.intent.source);
    if (!locator) return null;
    return prepareAutomaticHiding(context.directories, locator, {
        binding: job.intent.request.binding,
        models: roleplayHidingModels(context.directories, chosen.child.id),
        modelOverride: chosen.child.intent.request.modelOverride || '',
    });
}

function childRequest(job, turn = 0, history = [], lineage = null, decision = null, speakerIndex = 0) {
    const request = job.intent.request;
    const speaker = request.group?.speakers[speakerIndex];
    if (request.group && (!speaker || speaker.avatar !== (lineage?.worldInfo?.avatar ?? speaker.worldInfo.avatar))) {
        throw error('The saved group speaker changed.');
    }
    const worldInfo = lineage?.worldInfo ?? speaker?.worldInfo ?? request.worldInfo;
    const candidate = { version: 1, parentJobId: job.id, parentIntentHash: roleplayHash(job.intent) };
    if (turn) Object.assign(candidate, { turn, historyHash: roleplayHash(history) });
    if (lineage) candidate.lineageHash = lineage.hash;
    if (decision) candidate.decisionHash = decision.hash;
    if (request.group) Object.assign(candidate, { groupHash: request.group.hash, speakerIndex });
    return { binding: request.binding, maxTokens: request.maxTokens, serverPrompt: true,
        ...(request.mewmoryCatchUpOverride ? { mewmoryCatchUpOverride: request.mewmoryCatchUpOverride } : {}),
        ...(request.stream !== undefined ? { stream: request.stream } : {}),
        characterName: worldInfo.speakerNames.character, worldInfo, messages: [],
        ...(speaker?.modelOverride ? { modelOverride: speaker.modelOverride } : {}),
        // A member's own profile sends the request; the prompt still follows the chat's binding.
        ...(speaker?.connection ? { connectionBinding: speaker.connection } : {}),
        // Chat Completion stops at the other members' lines, as the page does; Text Completion keeps its own name stops.
        ...(speaker?.stops?.length && (!request.binding.backend || request.binding.backend === 'chat') ? { ephemeralStops: speaker.stops } : {}),
        workflowCandidate: candidate };
}

function savedChild(context, job, turn = 0) {
    const data = readArtifact(context.directories, job.id, childKey(turn));
    if (data === undefined) return null;
    const parent = getJob(context.directories, job.id);
    const { hash, ...record } = data;
    if (hash !== roleplayHash(record) || record.parentIntentHash !== roleplayHash(job.intent)
        || !record.jobId || !record.operationKey || !record.requestHash) throw error('The saved workflow child differs from its accepted request.');
    const child = getJob(context.directories, record.jobId);
    if (!parent || parent.owner !== job.owner || roleplayHash(parent.intent) !== roleplayHash(job.intent)
        || parent.cancellation?.requested || !child || child.parentId !== job.id || !parent.children.includes(child.id) || child.owner !== job.owner
        || child.type !== 'roleplay.candidate' || roleplayHash(child.intent.request) !== record.requestHash
        || child.intent.roleplay.operationKey !== record.operationKey) throw error('The saved workflow child needs recovery.');
    return { record, child };
}

function acceptedChild(context, job, turn = 0, history = [], lineage = null, decision = null, speakerIndex = 0) {
    if (turn < 0 || turn >= MAX_TURNS) throw error('The saved workflow needs a bounded model turn.', 'ROLEPLAY_WORKFLOW_CAPACITY');
    if (turn) validateRoleplayToolHistory(history, { allowMedia: false, maxMessages: 8192 });
    const request = childRequest(job, turn, history, lineage, decision, speakerIndex);
    const speaker = job.intent.request.group?.speakers[speakerIndex];
    // A named workflow publishes its saved prompts on every model turn it runs.
    const named = job.intent.request.named ?? null;
    const contributions = roleplayWorkflowContributions(named, { speaker, speakerIndex, history });
    const published = Boolean(turn) || Boolean(speaker) || Boolean(named);
    const source = lineage?.source ?? job.intent.source;
    const existing = savedChild(context, job, turn);
    if (existing) {
        if (existing.record.requestHash !== roleplayHash(request) || roleplayHash(existing.child.intent.source) !== roleplayHash(source)) {
            throw error('The accepted workflow model turn changed.');
        }
        if (published) saveRoleplayPromptContributions({ ...context, job: existing.child }, contributions);
        return existing;
    }
    const account = job.intent.media;
    const base = { owner: context.owner, directories: context.directories };
    const operationKey = `workflow:${job.id}:candidate:${turn}`;
    const admitted = admitRoleplayJob(base, account, { operationKey, source,
        effect: job.intent.request.effect, request, type: 'roleplay.candidate' });
    const child = getJob(context.directories, admitted.jobId);
    attachOwnedChild(context.directories, job.id, admitted.jobId,
        { parentIntentHash: roleplayHash(job.intent), childIntentHash: roleplayHash(child.intent) });
    const record = { parentIntentHash: roleplayHash(job.intent), jobId: admitted.jobId,
        operationKey, requestHash: roleplayHash(request) };
    writeArtifact(context.directories, job.id, childKey(turn), { ...record, hash: roleplayHash(record) });
    if (published) saveRoleplayPromptContributions({ ...context, job: child }, contributions);
    return savedChild(context, job, turn);
}

function selectedCandidate(context, job, child) {
    const base = { owner: context.owner, directories: context.directories };
    const completion = readRoleplayJobResult(base, job.intent.media, { operationKey: child.intent.roleplay.operationKey,
        jobId: child.id, effect: child.intent.effect, source: child.intent.source, request: child.intent.request });
    if (!completion || completion.kind !== 'candidate' || !['text', 'tool-turn'].includes(completion.turnKind)) {
        throw error('The saved workflow candidate has not completed a supported result.');
    }
    const candidate = readArtifact(context.directories, child.id, completion.candidateArtifact);
    const { hash, ...content } = candidate ?? {};
    if (hash !== completion.proofHash || hash !== roleplayHash(content) || content.intentHash !== roleplayHash(child.intent)
        || content.kind !== completion.turnKind || content.kind === 'text' && !content.output
        || content.kind === 'tool-turn' && !content.callsHash) throw error('The saved workflow candidate result changed.');
    return { completion, candidate, child };
}

function candidateText(output) {
    const text = output?.message?.mes ?? output?.messages?.[0]?.mes ?? output?.text;
    if (typeof text !== 'string' || Buffer.byteLength(text) > 256 * 1024) {
        throw error('The saved progressive reply is missing bounded text.');
    }
    return text;
}

function messageContainerOf(output) {
    return output?.message ?? output?.messages?.[0] ?? output;
}

// Only enrich new publication records. The output that was used for the
// automatic decision must still hash the same when an older job resumes.
function withContinuationMetadata(chosen) {
    if (!chosen.priorChunks?.length || blockedCandidate(chosen)) return chosen.output;
    const output = structuredClone(chosen.output);
    const message = messageContainerOf(output);
    const chunks = [...chosen.priorChunks, chosen.candidate.output].map(messageContainerOf);
    const extra = message.extra ??= {};
    const reasoning = chunks.map(chunk => chunk.extra?.reasoning).filter(Boolean);
    if (reasoning.length) extra.reasoning = reasoning.join('\n\n');
    const durations = chunks.map(chunk => chunk.extra?.reasoning_duration).filter(Number.isFinite);
    if (durations.length) extra.reasoning_duration = durations.reduce((sum, duration) => sum + duration, 0);
    const counts = chunks.map(chunk => chunk.extra?.token_count);
    if (counts.every(Number.isFinite) && typeof output.continuedText !== 'string') {
        extra.token_count = counts.reduce((sum, count) => sum + count, 0);
    }
    if (chunks[0].gen_started) message.gen_started = chunks[0].gen_started;
    return output;
}

function mergeCombinedMessageExtra(previous, current, first, second, wholeMessage = false) {
    const prevMsg = messageContainerOf(previous);
    const currMsg = messageContainerOf(current);
    const prevExtra = prevMsg?.extra ?? previous?.extra ?? {};
    const currExtra = currMsg?.extra ?? current?.extra ?? {};
    const prevPreIntercept = Array.isArray(prevExtra.inChatAgentPreGenerationInterceptHistory)
        ? prevExtra.inChatAgentPreGenerationInterceptHistory : [];
    const currPreIntercept = Array.isArray(currExtra.inChatAgentPreGenerationInterceptHistory)
        ? currExtra.inChatAgentPreGenerationInterceptHistory : [];
    if (prevPreIntercept.length || currPreIntercept.length) {
        currExtra.inChatAgentPreGenerationInterceptHistory = [...prevPreIntercept, ...currPreIntercept].slice(-10);
    }
    const prevHistory = Array.isArray(prevExtra.inChatAgentTransformHistory)
        ? prevExtra.inChatAgentTransformHistory.filter(entry => entry && typeof entry === 'object') : [];
    const currHistory = Array.isArray(currExtra.inChatAgentTransformHistory)
        ? currExtra.inChatAgentTransformHistory.filter(entry => entry && typeof entry === 'object') : [];
    if (prevHistory.length || currHistory.length) {
        // Continue Agents already record the whole message, and may rewrite its earlier text completely.
        const prefixedCurr = wholeMessage ? currHistory : currHistory.map(entry => ({
            ...entry,
            beforeText: typeof entry.beforeText === 'string' && !entry.beforeText.startsWith(first) ? first + entry.beforeText : entry.beforeText,
            afterText: typeof entry.afterText === 'string' && !entry.afterText.startsWith(first) ? first + entry.afterText : entry.afterText,
        }));
        const combined = [...prevHistory];
        const nextBaseline = prefixedCurr.length ? prefixedCurr[0].beforeText : first + second;
        if (combined.length && combined.at(-1).afterText !== nextBaseline) {
            combined.push({
                agentName: 'Continued',
                mode: 'continue',
                beforeText: combined.at(-1).afterText,
                afterText: nextBaseline,
                // No clock here: the root replays this join on every run and its saved decision hashes the result.
                timestamp: prefixedCurr[0]?.timestamp ?? combined.at(-1).timestamp,
            });
        }
        combined.push(...prefixedCurr);
        currExtra.inChatAgentTransformHistory = combined.slice(-10);
        currExtra.inChatAgentTransformRedo = [];
    }
}

function combinedCandidateOutput(previous, current, effect) {
    if (!previous) return current;
    const first = candidateText(previous), second = candidateText(current);
    if (Buffer.byteLength(first + second) > 256 * 1024) throw error('The combined reply exceeds its saved capacity.', 'ROLEPLAY_WORKFLOW_CAPACITY');
    const output = structuredClone(current);
    const effectiveFirst = effect === 'continue' && typeof previous.continuedText === 'string' ? previous.continuedText : first;
    if (!current.blockedProof) mergeCombinedMessageExtra(previous, output, effectiveFirst, second,
        effect === 'continue' && typeof current.continuedText === 'string');
    if (effect === 'append') {
        if (previous.message?.name !== output.message?.name || previous.message?.is_user !== false
            || output.message?.is_user !== false) throw error('The saved speaker changed during a continuation.');
        output.message.mes = first + second;
    } else if (effect === 'replace') {
        if (previous.messages?.length !== 1 || output.messages?.length !== 1
            || previous.messages[0].name !== output.messages[0].name) throw error('The saved replacement speaker changed.');
        output.messages[0].mes = first + second;
    } else {
        output.text = first + second;
        // This turn's Agent continuedText already contains the whole rewritten message.
        if (effect === 'continue' && typeof current.continuedText !== 'string' && previous.continuedText !== undefined) {
            if (typeof previous.continuedText !== 'string' || previous.continuedText.length > 256 * 1024) {
                throw error('The saved continued reply changed.');
            }
            output.continuedText = previous.continuedText + second;
        }
    }
    return output;
}

async function savedTextDecision(context, job, chosen, turn, output, fullText, decide = decideRoleplayWorkflowCandidate) {
    if (roleplayAgentsStopped({ ...context, job: chosen.child })) return { kind: 'final' };
    const policy = job.intent.request.automatic;
    if (!policy) return { kind: 'final' };
    const record = { parentIntentHash: roleplayHash(job.intent), childJobId: chosen.child.id,
        candidateHash: chosen.candidate.hash, turn, outputHash: roleplayHash(output) };
    const saved = readArtifact(context.directories, job.id, decisionKey(turn));
    if (saved !== undefined) {
        const { hash, ...content } = saved;
        const selectedText = output?.message?.mes ?? output?.messages?.[0]?.mes ?? output?.continuedText ?? output?.text;
        if (hash !== roleplayHash(content) || Object.entries(record).some(([key, value]) => roleplayHash(content[key]) !== roleplayHash(value))
            || !['swipe', 'continue', 'final'].includes(content.decision?.kind)
            || content.decision.textHash !== roleplayHash(selectedText)) {
            throw error('The saved automatic reply decision changed.');
        }
        return saved;
    }
    const decided = await decide(policy, output, { tokenizer: job.intent.request.worldInfo.tokenizer, fullText });
    // A Stop accepted while the decision was being made wins: the reply is kept as it stands.
    if (roleplayAgentsStopped({ ...context, job: chosen.child })) return { kind: 'final' };
    const value = { ...record, decision: decided, hash: roleplayHash({ ...record, decision: decided }) };
    writeArtifact(context.directories, job.id, decisionKey(turn), value);
    return value;
}

function rejectedSwipeHistory(history, chosen, decision, turn, assembled = chosen.candidate.output) {
    if (decision.decision.kind !== 'swipe') throw error('An automatic alternative needs its saved filter decision.');
    const message = chosen.candidate.output.message ?? chosen.candidate.output.messages?.[0];
    const text = message?.mes ?? chosen.candidate.output.continuedText ?? chosen.candidate.output.text;
    // The decision was made on the joined reply, which differs from this chunk after a continuation.
    const decided = assembled.message?.mes ?? assembled.messages?.[0]?.mes ?? assembled.continuedText ?? assembled.text;
    if (typeof text !== 'string' || roleplayHash(decided) !== decision.decision.textHash) {
        throw error('The rejected reply differs from its saved model result.');
    }
    const result = [...history, { role: 'assistant', content: text },
        { role: 'user', content: 'Generate an alternative reply to the previous response. Keep the selected speaker and existing conversation.' }];
    validateRoleplayToolHistory(result, { allowMedia: false, maxMessages: 8192 });
    if (Buffer.byteLength(JSON.stringify(result)) > 2 * 1024 * 1024 || turn + 1 >= MAX_TURNS) {
        throw error('The automatic alternatives need a reviewed selection.', 'ROLEPLAY_WORKFLOW_CAPACITY');
    }
    return result;
}

function continuedHistory(history, chosen, decision, turn, assembled = chosen.candidate.output) {
    if (decision.decision.kind !== 'continue') throw error('A continuation needs its saved decision.');
    const text = candidateText(chosen.candidate.output);
    if (roleplayHash(assembled.continuedText ?? candidateText(assembled)) !== decision.decision.textHash) {
        throw error('The continued chunk changed after its decision.');
    }
    const result = [...history, { role: 'assistant', content: text },
        { role: 'user', content: 'Continue the same reply as the same speaker. Do not repeat the saved text.' }];
    validateRoleplayToolHistory(result, { allowMedia: false, maxMessages: 8192 });
    if (Buffer.byteLength(JSON.stringify(result)) > 2 * 1024 * 1024 || turn + 1 >= MAX_TURNS) {
        throw error('The automatic continuation needs a reviewed selection.', 'ROLEPLAY_WORKFLOW_CAPACITY');
    }
    return result;
}

function savedToolHistory(context, job, chosen, turn, priorHistory) {
    const childContext = { ...context, job: chosen.child };
    const calls = readArtifact(context.directories, chosen.child.id, 'roleplay-native-tool-calls');
    if (!calls?.calls?.length || calls.hash !== chosen.candidate.callsHash || calls.calls.length > 32) {
        throw error('The saved workflow tool turn changed.');
    }
    const results = [];
    let latestLineage = null;
    for (const [index, call] of calls.calls.entries()) {
        const key = `roleplay-workflow-tool:${turn}:${index}`;
        const saved = readArtifact(context.directories, job.id, key);
        if (saved === undefined) admitBoundModelToolCall(childContext, index,
            latestLineage ? { lineageIndex: latestLineage.index } : {});
        const pointer = readArtifact(context.directories, chosen.child.id, `roleplay-native-tool-child:${index}`);
        if (!pointer || pointer.hash !== roleplayHash(Object.fromEntries(Object.entries(pointer).filter(([name]) => name !== 'hash')))) {
            throw error('The saved workflow tool pointer changed.');
        }
        const child = getJob(context.directories, pointer.childJobId);
        if (!child) throw error('The accepted workflow tool is missing.');
        attachOwnedChild(context.directories, job.id, child.id,
            { parentIntentHash: roleplayHash(job.intent), childIntentHash: roleplayHash(child.intent) });
        const record = { parentIntentHash: roleplayHash(job.intent), candidateHash: chosen.candidate.hash,
            callsHash: calls.hash, turn, index, toolPointerHash: pointer.hash,
            childJobId: child.id, childIntentHash: roleplayHash(child.intent) };
        if (saved !== undefined && roleplayHash(saved) !== roleplayHash({ ...record, hash: roleplayHash(record) })) {
            throw error('The saved workflow tool ownership changed.');
        }
        if (saved === undefined) writeArtifact(context.directories, job.id, key, { ...record, hash: roleplayHash(record) });
        const result = readBoundModelToolResult(childContext, index);
        if (!result.completed) {
            releaseBoundModelToolCall(childContext, index);
            releaseChildJobs(context.directories, job.id);
            return { waiting: true, childJobId: child.id };
        }
        if (result.childJobId !== child.id || roleplayHash(result.call) !== roleplayHash(call)) {
            throw error('The saved workflow tool result changed.');
        }
        results.push(result);
        const advanced = captureWorkflowToolLineage(context, { parent: job, candidate: chosen, turn, index, calls,
            results, previousSource: latestLineage?.source ?? chosen.child.intent.source });
        if (advanced) latestLineage = advanced;
    }
    const provider = readArtifact(context.directories, chosen.child.id, calls.providerStep);
    const messages = [toolCallMessage(provider?.response, calls.calls), ...results.map(result => ({ role: 'tool', tool_call_id: result.call.id, content: result.call.name === QIG_FUNCTION_TOOL_NAME
        ? qigFunctionToolResultText(result.result?.result) : JSON.stringify(result.result) }))];
    const images = results.filter(result => result.call.name === QIG_FUNCTION_TOOL_NAME).flatMap(result => qigToolResultImages(result.result));
    const history = [...priorHistory, ...messages];
    validateRoleplayToolHistory(history, { allowMedia: false, maxMessages: 8192 });
    const record = { parentIntentHash: roleplayHash(job.intent), candidateHash: chosen.candidate.hash,
        callsHash: calls.hash, turn, history, resultHashes: results.map(result => roleplayHash(result.result)) };
    if (Buffer.byteLength(JSON.stringify(record)) > 2 * 1024 * 1024) throw error('The saved workflow tool history exceeds its accepted capacity.',
        'ROLEPLAY_WORKFLOW_CAPACITY');
    const saved = readArtifact(context.directories, job.id, historyKey(turn));
    const value = { ...record, hash: roleplayHash(record) };
    if (saved !== undefined && roleplayHash(saved) !== roleplayHash(value)) throw error('The saved workflow tool history changed.');
    if (saved === undefined) writeArtifact(context.directories, job.id, historyKey(turn), value);
    const lineage = captureWorkflowToolLineage(context, { parent: job, candidate: chosen, turn, calls, results,
        previousSource: chosen.child.intent.source }) ?? latestLineage;
    return { history, lineage, images };
}

/**
 * The finished workflow chat, built from the chat as it is saved in this lock. Dialogue Colors may have recoloured a
 * message since the reply was accepted, so the chat is followed rather than asserted.
 */
/**
 * Whether the chat as it is saved now is the chat a finished write wrote. Dialogue Colors may have recoloured a
 * message since, so a later revision of the same chat is still that chat when it reads as the written records.
 */
function followsWrittenChat(current, written, records) {
    if (current.source.instanceId !== written.instanceId || current.source.revision < written.revision) return false;
    if (current.source.revision === written.revision) return current.source.rawHash === written.rawHash;
    return Boolean(records) && roleplayChatFollowHash(current.saved) === roleplayChatFollowHash({ records });
}

/**
 * The chat once every owned write of a reply is finished, checked again as the job closes. A recolour saved after
 * the last write is carried into the result, which reports the chat as it is saved now.
 */
function writtenChat(context, job, locator, written, records, message) {
    const checkLocked = lease => {
        const current = captureRoleplayStorageSourceLocked(lease, locator);
        if (!followsWrittenChat(current, written, records)) throw error(message);
        return current.source;
    };
    const carried = withNativeMediaReceipt(context, ({ lease }) => checkLocked(lease), { checkSource: false });
    return { revision: carried.revision, checkLocked };
}

function workflowRecordsLocked(context, job, chosen, lease, { source, priorSpeaker = null, priorSpeakerRecords = null, alternatives = [], hiding = null, hearing = null }) {
    const effect = job.intent.request.effect;
    // A joined chunk is verified against the child's own Agent output. A blocked-continuation proof lives on
    // the combined output, so that output stays the verified value.
    const proofOutput = !chosen.output?.blockedContinuationProof ? chosen.candidate.output : chosen.output;
    const selected = previewRoleplayWorkflowEffect(lease, { source, effect, output: withContinuationMetadata(chosen), proofOutput,
        request: chosen.child.intent.request, job: chosen.child });
    const { saved: currentSource } = followRoleplaySourceLocked(lease, source,
        { effect, followHash: chosen.child.intent.request.worldInfo?.chatFollowHash });
    const original = currentSource.records;
    const withAlternatives = addWorkflowAlternatives(selected, source, effect, chosen.output, original, alternatives);
    // A speaker who answered a line they missed has heard it now, as in the page.
    const heard = hearing && effect === 'append' ? recordGroupReplyHearing(withAlternatives, hearing.avatar, hearing.hears) : withAlternatives;
    const records = applyOverflowHiding(heard, hiding, currentSource.locator).records;
    const { source: storage } = captureRoleplayStorageSourceFromSavedChatLocked(lease, currentSource, currentSource.locator);
    if (priorSpeaker && !followsWrittenChat({ source: storage, saved: currentSource }, priorSpeaker.result, priorSpeakerRecords)) {
        throw error('The previous group speaker is not the saved completed chat.');
    }
    return { records, storage, original };
}

function finalPlan(context, job, chosen, { key = FINAL, speakerIndex = null, priorSpeaker = null, priorSpeakerRecords = null,
    alternatives = [], hiding = null, hearing = null } = {}) {
    const saved = readArtifact(context.directories, job.id, key);
    if (saved !== undefined) {
        const { hash, ...record } = saved;
        if (hash !== roleplayHash(record) || record.parentIntentHash !== roleplayHash(job.intent)
            || record.candidateHash !== chosen.candidate.hash || record.childJobId !== chosen.child.id
            || record.speakerIndex !== (speakerIndex ?? undefined)
            || record.alternativesHash !== (alternatives.length ? roleplayHash(alternatives) : undefined)
            || record.outputHash !== undefined && record.outputHash !== roleplayHash(chosen.output)
            || Boolean(record.named) !== Boolean(job.intent.request.named)) {
            throw error('The saved workflow delivery changed.');
        }
        return record;
    }
    const source = chosen.child.intent.source;
    const before = withNativeMediaReceipt(context, ({ lease }) =>
        workflowRecordsLocked(context, job, chosen, lease, { source, priorSpeaker, priorSpeakerRecords, alternatives, hiding, hearing }), { checkSource: false });
    const named = job.intent.request.named ? roleplayWorkflowResultFacts(job.intent.request.named,
        { before: before.original, after: before.records, messageIndex: source.message?.index ?? source.range?.start ?? null }) : null;
    if (job.intent.request.named && !named) throw error('The saved named workflow result changed.', 'ROLEPLAY_WORKFLOW_INVALID');
    const recordBytes = Buffer.byteLength(before.records.map(record => JSON.stringify(record)).join('\n'));
    if (recordBytes > (job.intent.request.capacity?.limitBytes ?? MAX_WORKFLOW_CHAT_BYTES)) {
        throw error('The finished reply exceeds its protected chat capacity.', 'ROLEPLAY_WORKFLOW_CAPACITY');
    }
    const proof = writeRoleplayWorkflowRecords(context, job.intent.media, before.records, speakerIndex);
    const record = { parentIntentHash: roleplayHash(job.intent), childJobId: chosen.child.id,
        candidateHash: chosen.candidate.hash, recordsHash: proof.recordsHash, recordsDigest: proof.digest,
        storage: before.storage, writeKey: speakerIndex === null ? `workflow:${job.id}:publish` : `workflow:${job.id}:speaker:${speakerIndex}`,
        ...(speakerIndex === null ? {} : { speakerIndex }),
        ...(named ? { named } : {}),
        ...(alternatives.length ? { alternativesHash: roleplayHash(alternatives) } : {}),
        ...(chosen.output !== chosen.candidate.output ? { outputHash: roleplayHash(chosen.output) } : {}),
        ...(roleplayHash(source) !== roleplayHash(job.intent.source) ? { sourceHash: roleplayHash(source) } : {}) };
    const value = { ...record, hash: roleplayHash(record) };
    const previous = readArtifact(context.directories, job.id, key);
    if (previous !== undefined && roleplayHash(previous) !== roleplayHash(value)) throw error('The saved workflow delivery changed.');
    if (previous === undefined) writeArtifact(context.directories, job.id, key, value);
    return record;
}

function publishPlan(context, job, chosen, plan, { effectId = 'final', proof = null, priorSpeaker = null, priorSpeakerRecords = null,
    alternatives = [], hiding = null, hearing = null } = {}) {
    const saved = readRoleplayWorkflowRecords(context, job.intent.media, proof);
    if (saved.proof.recordsHash !== plan.recordsHash || saved.proof.digest !== plan.recordsDigest) throw error('The saved workflow chat changed.');
    return withNativeMediaReceipt(context, ({ lease, value, save }) => {
        if (value.state === 'closed') throw error('This reply was released before its chat write.');
        if (context.signal?.aborted || getJob(context.directories, job.id)?.cancellation?.requested) {
            throw error('The saved workflow was cancelled before its protected chat write.');
        }
        const prior = value.effects[effectId];
        if (prior && (prior.candidateHash !== plan.candidateHash || prior.recordsHash !== plan.recordsHash
            || prior.writeKey !== plan.writeKey || !['writing', 'done'].includes(prior.state))) throw error('The saved workflow write differs.');
        const effect = job.intent.request.effect;
        const source = chosen.child.intent.source;
        let commit = { storage: plan.storage, records: saved.records };
        const write = () => ({ operationKey: plan.writeKey, mode: 'update', sourceKind: 'storage', source: commit.storage, records: commit.records,
            allowShrink: effect === 'replace', backup: { deferBackup: true } });
        // The write is found by its key before the chat is read: after a restart the chat may already hold it, and a
        // write waiting to finish refuses every chat read until it is settled. Its key is this reply's alone, and its
        // contents are the planned write or the one rebuilt over a recolour.
        const planned = roleplayChatWriteIdentity(lease, write());
        const progress = roleplayChatWriteProgressLocked(lease, plan.writeKey);
        if (progress && progress.intentHash !== planned.intentHash && progress.intentHash !== prior?.writeIntent) throw error('The saved workflow write differs.');
        // The intent of the write as it was made, kept on the finished record: a write rebuilt over a recolour is
        // not the planned write, and a retry finds it again by this intent while its receipt still exists.
        let intent = planned.intentHash;
        let result = null;
        if (progress?.state === 'closed') {
            cleanupRoleplayReceiptsLocked(lease, planned.operationKeyHash);
            result = progress.result;
            intent = progress.intentHash;
        } else if (progress?.state === 'pending') {
            result = settleRoleplayChatWriteLocked(lease, plan.writeKey, roleplayNativeHost);
            intent = progress.intentHash;
        } else if (prior?.state === 'done') {
            // A finished write whose receipt has since been pruned replays from its recorded result.
            result = prior.result;
            intent = prior.writeIntent ?? intent;
        }
        if (!result) {
            // The write was planned in an earlier lock, and a Dialogue Colors save may have recoloured the chat since
            // (a retried or restarted publish), so it follows the chat as it is saved now and is built again from it.
            // The rebuilt chat must be the planned chat apart from that recolour.
            const followed = followRoleplaySourceLocked(lease, source,
                { effect, followHash: chosen.child.intent.request.worldInfo?.chatFollowHash }).saved;
            const { source: storage } = captureRoleplayStorageSourceFromSavedChatLocked(lease, followed, followed.locator);
            const same = other => ['instanceId', 'revision', 'rawHash'].every(key => storage[key] === other?.[key]);
            if (!same(plan.storage)) {
                commit = workflowRecordsLocked(context, job, chosen, lease, { source, priorSpeaker, priorSpeakerRecords, alternatives, hiding, hearing });
                if (roleplayChatFollowHash({ records: commit.records }) !== roleplayChatFollowHash({ records: saved.records })) {
                    throw error('The saved workflow chat changed.');
                }
            }
            intent = roleplayChatWriteIdentity(lease, write()).intentHash;
            value.effects[effectId] = { state: 'writing', candidateHash: plan.candidateHash,
                recordsHash: plan.recordsHash, writeKey: plan.writeKey, writeIntent: intent };
            save();
            try {
                result = commitSingleChatWriteLocked(lease, write(), roleplayNativeHost);
            } catch (failure) {
                // A write that staged nothing has not touched the chat: release its mark, so a reply that never commits
                // can still be kept. A write waiting to finish keeps the mark and replays with this same input.
                if (!failure?.roleplayWritePending) { delete value.effects[effectId]; save(); }
                throw failure;
            }
        }
        if (prior?.state === 'done' && roleplayHash(prior.result) !== roleplayHash(result)) throw error('The saved workflow write changed.');
        value.effects[effectId] = { state: 'done', candidateHash: plan.candidateHash,
            recordsHash: plan.recordsHash, writeKey: plan.writeKey, writeIntent: intent, result };
        save();
        return result;
    }, { checkSource: false });
}

function completedSpeaker(context, job, index, previous = null) {
    const saved = readArtifact(context.directories, job.id, speakerKey(index));
    if (saved === undefined) return null;
    const { hash, ...record } = saved;
    if (hash !== roleplayHash(record) || record.parentIntentHash !== roleplayHash(job.intent) || record.index !== index
        || record.previousHash !== (previous?.hash ?? null) || record.avatar !== job.intent.request.group?.speakers[index]?.avatar
        || !record.result || !record.candidateHash || !record.planHash
        || !Number.isSafeInteger(record.turnEnd) || record.turnEnd <= index || record.turnEnd > MAX_TURNS) {
        throw error('The saved group speaker completion changed.');
    }
    const proof = readRoleplayWorkflowRecords(context, job.intent.media, index);
    const plan = readArtifact(context.directories, job.id, `${FINAL}:${index}`);
    const media = withNativeMediaReceipt(context, ({ value }) => value.effects[`speaker:${index}`], { checkSource: false });
    const { hash: planHash, ...planRecord } = plan ?? {};
    if (proof.proof.recordsHash !== plan?.recordsHash || planHash !== roleplayHash(planRecord)
        || planHash !== record.planHash
        || media?.state !== 'done' || roleplayHash(media.result) !== roleplayHash(record.result)
        || media.candidateHash !== record.candidateHash) throw error('The saved group speaker needs its owned write proof.');
    return saved;
}

function continuationPrefixText(context, source) {
    try {
        if (!Number.isSafeInteger(source?.message?.index)) return '';
        const media = context.job?.intent?.media;
        if (!media) return '';
        const saved = readRoleplayChat({ owner: context.owner, directories: context.directories,
            accountId: media.accountId, dataEpoch: media.dataEpoch }, source.locator);
        const record = saved.records[source.message.index + 1];
        return typeof record?.mes === 'string' ? record.mes : '';
    } catch {
        return '';
    }
}

function continuationSuffixText(output, prefix) {
    const continued = typeof output?.continuedText === 'string' ? output.continuedText : null;
    const raw = typeof output?.text === 'string' ? output.text : '';
    // A full continuedText that still starts with the authoritative source
    // prefix is cumulative; it already includes every earlier suffix for this
    // reply. A raw chunk is only this turn's new text.
    if (continued && prefix && continued.startsWith(prefix)) {
        return { suffix: continued.slice(prefix.length), cumulative: true };
    }
    if (continued && !prefix) return { suffix: raw || continued, cumulative: false };
    if (continued !== null) return { suffix: raw || continued, cumulative: false };
    return { suffix: raw, cumulative: false };
}

function nextContinuationSuffix(previous, current) {
    if (!current) return previous ?? '';
    return current.cumulative ? current.suffix : (previous ?? '') + current.suffix;
}

function markWorkflowReply(output, job, childJobId) {
    const marker = { version: 1, rootJobId: job.id, childJobId };
    const message = output?.message ?? output?.messages?.[0];
    if (message) message.extra = { ...message.extra, roleplay_workflow_reply: marker };
    if (output && typeof output === 'object') output.extra = { ...output.extra, roleplay_workflow_reply: marker };
    return output;
}

async function advanceSpeaker(context, job, chosen, index, turnEnd, previous = null, alternatives = [], hiding = null, beforeCommit = null) {
    const prior = completedSpeaker(context, job, index, previous);
    if (prior) return prior;
    const accepted = job.intent.request.group.speakers[index];
    if (chosen.child.intent.request.worldInfo.avatar !== accepted.avatar || chosen.candidate.kind !== 'text') {
        throw error('The saved group speaker differs from its accepted turn.');
    }
    const output = structuredClone(chosen.output ?? chosen.candidate.output);
    const message = output.message ?? output.messages?.[0];
    if (message) {
        message.force_avatar = accepted.avatar;
        message.original_avatar = accepted.avatar;
        message.extra = { ...message.extra, gen_id: job.intent.request.group.generationId };
        // A new reply records who heard it, as page replies do.
        if (accepted.audience && job.intent.request.effect === 'append') message.extra.group_scene = structuredClone(accepted.audience);
    } else if (job.intent.request.effect !== 'append') {
        output.extra = { ...output.extra, gen_id: job.intent.request.group.generationId };
    }
    const blocked = Boolean((output.message ?? output.messages?.[0] ?? output)?.extra?.generation_outcome);
    chosen.output = blocked ? output : markWorkflowReply(output, job, chosen.child.id);
    const priorSpeakerRecords = previous ? readRoleplayWorkflowRecords(context, job.intent.media, previous.index).records : null;
    const plan = finalPlan(context, job, chosen, { key: `${FINAL}:${index}`, speakerIndex: index,
        priorSpeaker: previous, priorSpeakerRecords, alternatives, hiding,
        ...(Number.isSafeInteger(accepted.hears) ? { hearing: { avatar: accepted.avatar, hears: accepted.hears } } : {}) });
    if (beforeCommit) await beforeCommit(index);
    const result = publishPlan(context, job, chosen, plan, { effectId: `speaker:${index}`, proof: index, priorSpeaker: previous,
        priorSpeakerRecords, alternatives, hiding,
        ...(Number.isSafeInteger(accepted.hears) ? { hearing: { avatar: accepted.avatar, hears: accepted.hears } } : {}) });
    const record = { parentIntentHash: roleplayHash(job.intent), previousHash: previous?.hash ?? null,
        index, turnEnd, avatar: accepted.avatar, childJobId: chosen.child.id, candidateHash: plan.candidateHash,
        planHash: roleplayHash(plan), result };
    const value = { ...record, hash: roleplayHash(record) };
    const old = readArtifact(context.directories, job.id, speakerKey(index));
    if (old !== undefined && roleplayHash(old) !== roleplayHash(value)) throw error('The saved group speaker changed.');
    if (old === undefined) writeArtifact(context.directories, job.id, speakerKey(index), value);
    return value;
}

async function runGroupWorkflow(context, job, beforePublication, decideCandidate, beforeCommit) {
    const speakers = job.intent.request.group.speakers;
    let previous = null;
    const completed = [];
    let turn = 0;
    for (const [index] of speakers.entries()) {
        const prior = completedSpeaker(context, job, index, previous);
        if (prior) {
            completed.push(prior);
            previous = prior;
            turn = prior.turnEnd;
            if (turn >= MAX_TURNS || readArtifact(context.directories, prior.childJobId, 'roleplay-blocked-output') || roleplayAgentsStopped({ ...context, job: getJob(context.directories, prior.childJobId) })) break;
            continue;
        }
        const speakerStart = turn;
        let lineage = index ? nextGroupLineage(context, job, previous, index) : null;
        let history = [];
        const toolImages = [];
        let decision = null;
        let progressiveOutput = null;
        let priorChunks = [];
        let continuationPrefix = null;
        let continuationSuffix = null;
        let done = null;
        while (turn < MAX_TURNS) {
            const child = acceptedChild(context, job, turn, history, lineage, decision, index).child;
            if (child.state !== 'completed') {
                releaseChildJobs(context.directories, job.id);
                return { waiting: true, childJobId: child.id };
            }
            const chosen = selectedCandidate(context, job, child);
            if (blockedCandidate(chosen)) {
                chosen.output = combinedCandidateOutput(progressiveOutput, chosen.candidate.output, job.intent.request.effect);
                if (progressiveOutput) saveBlockedContinuationProof(context.directories, chosen.child, chosen.output, progressiveOutput);
                done = await advanceSpeaker(context, job, chosen, index, turn + 1, previous, [], null, beforeCommit);
                turn++;
                break;
            }
            if (chosen.candidate.kind === 'tool-turn') {
                const handled = savedToolHistory(context, job, chosen, turn, history);
                if (handled.waiting) return handled;
                history = handled.history;
                lineage = handled.lineage ?? lineage;
                toolImages.push(...handled.images);
                turn++;
                continue;
            }
            const assembled = combinedCandidateOutput(progressiveOutput, chosen.candidate.output, job.intent.request.effect);
            decision = await savedTextDecision(context, job, chosen, turn, assembled, candidateText(assembled), decideCandidate);
            chosen.output = assembled;
            const continuous = job.intent.request.effect === 'continue';
            if (continuous && continuationPrefix === null) {
                continuationPrefix = continuationPrefixText(context, chosen.child.intent.source);
            }
            const currentSuffix = continuous
                ? continuationSuffixText(chosen.candidate.output, continuationPrefix ?? '') : null;
            const kind = decision.decision?.kind ?? decision.kind;
            if (kind === 'final' || (turn === MAX_TURNS - 1 && kind === 'continue')) {
                chosen.priorChunks = priorChunks;
                recordWorkflowReplyText(context, job, turn, assembled, { speakerIndex: index,
                    ...(continuous ? { continuation: { prefix: continuationPrefix ?? '',
                        suffix: nextContinuationSuffix(continuationSuffix, currentSuffix) } } : {
                        chunk: false }) });
                const alternatives = collectWorkflowAlternatives(context, job, { start: speakerStart, end: turn,
                    effect: job.intent.request.effect, speakerIndex: index, combine: combinedCandidateOutput,
                    candidateAt: previousTurn => selectedCandidate(context, job, savedChild(context, job, previousTurn).child) });
                if (toolImages.length) chosen.output = attachQigToolImages(structuredClone(assembled), toolImages);
                const hiding = await prepareWorkflowHiding(context, job, chosen);
                done = await advanceSpeaker(context, job, chosen, index, turn + 1, previous, alternatives, hiding, beforeCommit);
                turn++;
                break;
            }
            if (turn === MAX_TURNS - 1) throw error('The group speaker needs a reviewed selection.', 'ROLEPLAY_WORKFLOW_CAPACITY');
            if (decision.decision.kind === 'swipe') {
                history = rejectedSwipeHistory(history, chosen, decision, turn, assembled);
                progressiveOutput = null;
                priorChunks = [];
                continuationSuffix = null;
                recordWorkflowReplyText(context, job, turn, null, { selected: false, speakerIndex: index });
            } else {
                continuationSuffix = nextContinuationSuffix(continuationSuffix, currentSuffix);
                recordWorkflowReplyText(context, job, turn, assembled, { speakerIndex: index,
                    ...(continuous ? { continuation: { prefix: continuationPrefix ?? '', suffix: continuationSuffix } }
                        : { chunk: false }) });
                history = continuedHistory(history, chosen, decision, turn, assembled);
                progressiveOutput = assembled;
                priorChunks.push(chosen.candidate.output);
            }
            turn++;
        }
        if (!done) throw error('The group speaker did not complete a bounded model turn.', 'ROLEPLAY_WORKFLOW_CAPACITY');
        completed.push(done);
        previous = done;
        await beforePublication?.(index);
        if (turn >= MAX_TURNS || readArtifact(context.directories, done.childJobId, 'roleplay-blocked-output') || roleplayAgentsStopped({ ...context, job: getJob(context.directories, done.childJobId) })) break;
    }
    const blockedOutcome = readArtifact(context.directories, completed.at(-1).childJobId, 'roleplay-blocked-output')?.outcome;
    const last = completed.at(-1).result;
    // A recolour saved after the last speaker is kept, and the result reports the chat as it is saved now.
    const written = writtenChat(context, job, job.intent.source.locator, last,
        readRoleplayWorkflowRecords(context, job.intent.media, completed.length - 1).records,
        'The group chat no longer matches its last owned speaker write.');
    const result = { ...(blockedOutcome ? { generationOutcome: blockedOutcome } : {}), status: 'completed', childJobId: completed.at(-1).childJobId,
        ...(roleplayAgentsFailed({ ...context, job: getJob(context.directories, completed.at(-1).childJobId) }) ? { agentsFailed: true } : {}),
        candidateHash: completed.at(-1).candidateHash,
        writeId: last.writeId, revision: written.revision, instanceId: last.instanceId, speakers: completed.map(entry => ({
            avatar: entry.avatar, childJobId: entry.childJobId, writeId: entry.result.writeId,
        })) };
    finishNativeMediaJob(context, result, { checkSource: false, checkLocked: (lease, value) => {
        for (const [index, entry] of completed.entries()) {
            const effect = value.effects[`speaker:${index}`];
            if (effect?.state !== 'done' || effect.candidateHash !== entry.candidateHash
                || roleplayHash(effect.result) !== roleplayHash(entry.result)) {
                throw error('A saved group speaker write needs recovery.');
            }
        }
        written.checkLocked(lease);
    } });
    return { result };
}

function nextGroupLineage(context, job, previous, index) {
    const next = job.intent.request.group.speakers[index];
    const account = job.intent.media;
    const base = { owner: context.owner, directories: context.directories };
    const key = `roleplay-workflow-group-lineage:${index}`;
    const existing = readArtifact(context.directories, job.id, key);
    if (existing !== undefined) {
        const { hash, ...record } = existing;
        if (hash !== roleplayHash(record) || record.parentIntentHash !== roleplayHash(job.intent)
            || record.previousHash !== previous.hash || record.index !== index || record.worldInfo?.avatar !== next.avatar
            || roleplayHash(record.worldInfo.source) !== roleplayHash(record.source)
            || record.account.accountId !== account.accountId || record.account.dataEpoch !== account.dataEpoch) {
            throw error('The saved group speaker lineage changed.');
        }
        return existing;
    }
    // The previous speaker's reply may have been recoloured since it was written; the next speaker then follows the
    // chat as it is saved now.
    const written = readRoleplayWorkflowRecords(context, job.intent.media, previous.index).records;
    const source = withNativeMediaReceipt(context, ({ lease }) => {
        if (!followsWrittenChat(captureRoleplayStorageSourceLocked(lease, job.intent.source.locator), previous.result, written)) {
            throw error('The group chat does not match its owned previous speaker.');
        }
        const selected = captureRoleplaySourceLocked(lease, { locator: job.intent.source.locator, groupId: job.intent.source.groupId }).source;
        if (roleplayHash(selected.dependencies) !== roleplayHash(job.intent.source.dependencies)) {
            throw error('A group member changed after the accepted speaker selection.');
        }
        return selected;
    }, { checkSource: false });
    const worldInfo = captureRoleplayWorldInfo(base, account, source, { avatar: next.avatar,
        maxContext: job.intent.request.worldInfo.maxContext, tokenizer: job.intent.request.worldInfo.tokenizer,
        trigger: job.intent.request.worldInfo.global.trigger, serverPrompt: true,
        bundledMacros: job.intent.request.worldInfo.bundledMacros ?? null,
        browserMacros: job.intent.request.worldInfo.browserMacros ?? null,
        nativeBindingVersion: job.intent.request.worldInfo.nativeBindingVersion,
        mediaPolicyVersion: job.intent.request.worldInfo.mediaPolicyVersion ?? 0, mediaBinding: job.intent.request.worldInfo.mediaBinding ?? null,
        groupTurn: next.worldInfo?.groupTurn ?? null });
    const record = { parentIntentHash: roleplayHash(job.intent), previousHash: previous.hash, index,
        source, worldInfo, account: { accountId: account.accountId, dataEpoch: account.dataEpoch } };
    const value = { ...record, hash: roleplayHash(record) };
    writeArtifact(context.directories, job.id, key, value);
    return value;
}

export function recoverWaitingRoleplayWorkflow({ job, directories, owner }) {
    if (job.type !== 'media.roleplay-workflow' || job.state !== 'waiting' || job.stage !== 'children') return;
    const current = getJob(directories, job.id);
    if (!current || current.owner !== owner || current.cancellation?.requested || !current.children.length) return;
    const children = current.children.map(id => getJob(directories, id));
    if (children.some(child => !child || child.parentId !== current.id || child.owner !== owner)) {
        throw error('The workflow lost an attached child.');
    }
    if (children.every(child => child.state === 'completed')) updateJob(directories, current.id, { state: 'queued', stage: 'children-completed' });
    else if (children.some(child => ['failed', 'interrupted', 'conflict', 'cancelled'].includes(child.state))) {
        const child = children.find(child => ['failed', 'interrupted', 'conflict', 'cancelled'].includes(child.state));
        const reason = typeof child.error?.message === 'string' && child.error.message.trim()
            ? child.error.message.trim().slice(0, 500) : uiText('A reply step stopped before it finished.');
        const uncertainty = child.recoverability === 'unknown-outcome'
            ? uiText('The provider may still have processed this request, so it was not retried automatically.') : '';
        const code = child.error?.code === 'GENERATION_BLOCKED' || String(child.error?.code || '').startsWith('MEWMORY_WAIT_')
            ? child.error.code : 'ROLEPLAY_WORKFLOW_CHILD';
        updateJob(directories, current.id, { state: 'interrupted', stage: 'child-needs-recovery', error: { code, message: [reason, uncertainty].filter(Boolean).join(' '),
            ...(uncertainty ? { messageParts: [reason, uncertainty] } : {}),
            ...(child.error?.reason === 'protected-file' ? { reason: child.error.reason } : {}),
            ...(child.error?.generationOutcome ? { generationOutcome: child.error.generationOutcome } : {}) } });
    }
}

export async function runRoleplayWorkflowJob(context, options = {}) {
    try {
        return await executeRoleplayWorkflowJob(context, options);
    } catch (error) {
        // A candidate can be complete while the root's protected publication is
        // refused. Keep that full paid text once, in the same chat, instead of
        // losing it with the terminal root.
        try { preserveRoleplayWorkflowReply(context, error); } catch (keepError) {
            console.warn('[Roleplay] The finished workflow reply could not be preserved.', keepError?.message ?? keepError);
        }
        throw error;
    }
}

async function executeRoleplayWorkflowJob(context, { beforePublication, beforeCommit, decideCandidate } = {}) {
    const job = root(context);
    setJobResume(context.directories, job.id, 'roleplay-workflow');
    const closed = withNativeMediaReceipt(context, ({ value }) => value.state === 'closed' ? value.result : null,
        { checkSource: false });
    if (closed) return { result: closed };
    if (job.intent.request.group) return runGroupWorkflow(context, job, beforePublication, decideCandidate, beforeCommit);
    let chosen;
    let history = [];
    const toolImages = [];
    let lineage = null;
    let decision = null;
    let progressiveOutput = null;
    let priorChunks = [];
    let continuationPrefix = null;
    let continuationSuffix = null;
    let turn = 0;
    for (; turn < MAX_TURNS; turn++) {
        const child = acceptedChild(context, job, turn, history, lineage, decision).child;
        if (child.state !== 'completed') {
            releaseChildJobs(context.directories, job.id);
            return { waiting: true, childJobId: child.id };
        }
        chosen = selectedCandidate(context, job, child);
        if (blockedCandidate(chosen)) {
            chosen.output = combinedCandidateOutput(progressiveOutput, chosen.candidate.output, job.intent.request.effect);
            if (progressiveOutput) saveBlockedContinuationProof(context.directories, chosen.child, chosen.output, progressiveOutput);
            break;
        }
        if (chosen.candidate.kind === 'text') {
            const continuous = job.intent.request.effect === 'continue';
            if (continuous && continuationPrefix === null) {
                continuationPrefix = continuationPrefixText(context, chosen.child.intent.source);
            }
            const currentSuffix = continuous
                ? continuationSuffixText(chosen.candidate.output, continuationPrefix ?? '') : null;
            const assembled = combinedCandidateOutput(progressiveOutput, chosen.candidate.output, job.intent.request.effect);
            decision = await savedTextDecision(context, job, chosen, turn, assembled, candidateText(assembled), decideCandidate);
            chosen.output = assembled;
            const kind = decision.decision?.kind ?? decision.kind;
            if (kind === 'final' || (turn === MAX_TURNS - 1 && kind === 'continue')) {
                chosen.priorChunks = priorChunks;
                recordWorkflowReplyText(context, job, turn, assembled, continuous
                    ? { continuation: { prefix: continuationPrefix ?? '',
                        suffix: nextContinuationSuffix(continuationSuffix, currentSuffix) } }
                    : { chunk: false });
                break;
            }
            if (turn === MAX_TURNS - 1) throw error('The automatic reply limit needs reviewed recovery.', 'ROLEPLAY_WORKFLOW_CAPACITY');
            if (decision.decision.kind === 'swipe') {
                history = rejectedSwipeHistory(history, chosen, decision, turn, assembled);
                progressiveOutput = null;
                priorChunks = [];
                continuationSuffix = null;
                recordWorkflowReplyText(context, job, turn, null, { selected: false });
                chosen = null;
                continue;
            }
            continuationSuffix = nextContinuationSuffix(continuationSuffix, currentSuffix);
            recordWorkflowReplyText(context, job, turn, assembled, continuous
                ? { continuation: { prefix: continuationPrefix ?? '', suffix: continuationSuffix } }
                : { chunk: false });
            history = continuedHistory(history, chosen, decision, turn, assembled);
            progressiveOutput = assembled;
            priorChunks.push(chosen.candidate.output);
            chosen = null;
            continue;
        }
        const handled = savedToolHistory(context, job, chosen, turn, history);
        if (handled.waiting) return handled;
        history = handled.history;
        lineage = handled.lineage;
        toolImages.push(...handled.images);
        chosen = null;
    }
    if (!chosen) throw error(uiText('The model did not finish within the saved tool turn limit.'), 'ROLEPLAY_WORKFLOW_CAPACITY');
    const alternatives = blockedCandidate(chosen) ? [] : collectWorkflowAlternatives(context, job, { start: 0, end: turn,
        effect: job.intent.request.effect, combine: combinedCandidateOutput, candidateAt: previousTurn =>
            selectedCandidate(context, job, savedChild(context, job, previousTurn).child) });
    const hiding = await prepareWorkflowHiding(context, job, chosen);
    const blocked = blockedCandidate(chosen);
    if (!blocked && toolImages.length) chosen.output = attachQigToolImages(structuredClone(chosen.output), toolImages);
    if (!blocked) chosen.output = markWorkflowReply(chosen.output, job, chosen.child.id);
    const plan = finalPlan(context, job, chosen, { alternatives, hiding });
    await beforeCommit?.();
    const outcome = publishPlan(context, job, chosen, plan, { alternatives, hiding });
    await beforePublication?.();
    // A recolour saved after the reply's write is kept, and the result reports the chat as it is saved now.
    const written = writtenChat(context, job, plan.storage.locator, outcome,
        readRoleplayWorkflowRecords(context, job.intent.media).records, 'The chat no longer matches its owned workflow write.');
    const result = { ...(blockedCandidate(chosen) ? { generationOutcome: (chosen.candidate.output.message ?? chosen.candidate.output.messages?.[0] ?? chosen.candidate.output).extra.generation_outcome } : {}), status: 'completed', childJobId: chosen.child.id, candidateHash: chosen.candidate.hash,
        ...(roleplayAgentsFailed({ ...context, job: chosen.child }) ? { agentsFailed: true } : {}),
        writeId: outcome.writeId, revision: written.revision, instanceId: outcome.instanceId,
        ...(plan.named ? { named: plan.named } : {}) };
    finishNativeMediaJob(context, result, { checkSource: false,
        checkLocked: (lease, value) => {
            const effect = value.effects.final;
            if (effect?.state !== 'done' || effect.recordsHash !== plan.recordsHash
                || effect.candidateHash !== plan.candidateHash || roleplayHash(effect.result) !== roleplayHash(outcome)) {
                throw error('The saved workflow write needs recovery.');
            }
            written.checkLocked(lease);
        } });
    return { result };
}

registerHandler('media.roleplay-workflow', runRoleplayWorkflowJob);
