import { projectPromptMediaRecords } from '../../public/scripts/prompt-media-policy.js';
import { appendHelperPrefillMessages } from '../../public/scripts/extensions/helper-prefill.js';
import { buildPromptTransformCharacterContext, buildPromptTransformRecentChat, formatPromptTransformCharacterContext, getAgentLengthTarget, getAgentTargetLanguage, isTranslatorAgent,
    resolveCharacterContextNames, shouldIncludePromptTransformCharacterContext } from '../../public/scripts/extensions/in-chat-agents/prompt-transform-context.js';
import { ACTIVE_LORE_MACRO, buildAgentContextMacros, lowerCaseMacroNames, capturePresetPrompts, captureSecretsTrackerState, captureTrackerState, PRESET_PROMPTS_MACRO, SECRETS_TRACKER_MACRO, TRACKER_STATE_MACRO, usesAgentMacro } from '../../public/scripts/extensions/in-chat-agents/agent-context-macros.js';
import { mergeChatPresetSettings } from '../../public/scripts/chat-preset-request.js';
import { CONTINUITY_NOTES_MACRO, describeTextCorrections, isContinuityCorrector, latestContinuityNotes } from '../../public/scripts/extensions/in-chat-agents/continuity-link.js';
import { applyRegexScriptList } from '../../public/scripts/extensions/in-chat-agents/regex-scripts.js';
import { buildRegexScriptRefsForAgent } from '../../public/scripts/extensions/in-chat-agents/regex-snapshot-store.js';
import { inspectTrackerRepairState, mergeTrackerRepairPayload, repairTrackerFieldOrder, TRACKER_REPAIR_INSTRUCTION } from '../../public/scripts/extensions/in-chat-agents/tracker-state.js';
import { buildPromptTransformSynthesisMessages, composePromptTransformDraft, planPromptTransformStages, runOrderedPromptTransformStages, runPromptTransformStages } from '../../public/scripts/extensions/in-chat-agents/prompt-transform-synthesis.js';
import { postPromptBatches } from '../../public/scripts/extensions/in-chat-agents/single-prompt.js';
import { isLikelyPromptTransformRefusal } from '../../public/scripts/extensions/in-chat-agents/prompt-transform-refusal.js';
import { buildThinkingRecoveryMessages, cleanThinkingRecoveryOutput, isThinkingRecoveryAgent } from '../../public/scripts/extensions/in-chat-agents/thinking-recovery.js';
import { createMacroEnvironment } from '../macros/index.js';
import { createProviderScope, readArtifact, unresolvedProviderStep, writeArtifact } from '../jobs/artifacts.js';
import { roleplayError, roleplayHash, withRoleplayAccount } from '../roleplay-store.js';
import { readRoleplayAgents, readRoleplayHistoryAgents } from './roleplay-agents-source.js';
import { captureAgentHistoryScripts, captureCompanionHistoryPolicies } from './agent-history.js';
import { prepareCompanionFeedback } from './companion-feedback.js';
import { agentTokenLimit, isNativeCompanion } from './agent-definition.js';
import { effectiveCompanionGroupCadence, GROUP_CADENCE_TURN, groupMembersAllow } from '../../public/scripts/extensions/in-chat-agents/group-agent-policy.js';
import { runAgentModelStep } from './agent-model-step.js';
import { stripSavedAuxiliaryTrackerEchoes } from '../../public/scripts/extensions/in-chat-agents/companion/companion-tracker-context.js';
import { validateRoleplayToolHistory } from './roleplay-contributions.js';
import { requireJobApproval } from './job-approvals.js';
import { captureRoleplayWorldInfoForAgentScan, prepareRoleplayWorldInfo } from './world-info.js';
import { activeRoleplayAuthorNote } from './roleplay-prompt.js';
import { agentMessageExtra, agentTransformHistory, reconcileAgentTrackerMetadata } from './agent-message-state.js';
import { beginDiagnosticAgent, endDiagnosticAgent } from '../diagnostic-activity.js';
import { isRoleplayAgentStop, roleplayAgentsStopped } from './roleplay-agent-stop.js';
import { roleplayFollowRecords } from './roleplay-chat-follow.js';
import { uiText } from '../../public/scripts/ui-text.js';

const fail = message => roleplayError('ROLEPLAY_AGENT_RECOVERY', message, 409);
const join = (left, right) => !left ? right : !right ? left : left + (/\n\n$/.test(left) ? '' : /\n$/.test(left) ? '\n' : '\n\n') + right;
const inline = agent => !isNativeCompanion(agent) && agent.category !== 'tool';
const outputStages = new Set(['normal', 'continue', 'swipe', 'regenerate']);

function readPhase(context, account, name, identity) {
    const saved = withRoleplayAccount({ owner: context.owner, directories: context.directories }, account,
        () => readArtifact(context.directories, context.job.id, name));
    if (saved === undefined) return undefined;
    const { hash, ...data } = saved || {};
    if (hash !== roleplayHash(data) || data.identity !== identity) throw fail('The saved Agent phase changed.');
    return saved;
}

function savedPhaseIdentity(context, account, names, identities) {
    const saved = withRoleplayAccount({ owner: context.owner, directories: context.directories }, account,
        () => names.map(name => readArtifact(context.directories, context.job.id, name)?.identity));
    return identities.find(identity => saved.includes(identity)) ?? identities[0];
}

function savePhase(context, account, name, data) {
    const value = { ...data, hash: roleplayHash(data) };
    if (Buffer.byteLength(JSON.stringify(value)) > 2 * 1024 * 1024) throw fail('The Agent phase exceeds its saved limit.');
    return withRoleplayAccount({ owner: context.owner, directories: context.directories }, account, () => {
        const previous = readArtifact(context.directories, context.job.id, name);
        if (previous !== undefined && roleplayHash(previous) !== roleplayHash(value)) throw fail('The saved Agent phase differs.');
        if (previous === undefined) writeArtifact(context.directories, context.job.id, name, value);
        return previous ?? value;
    });
}

function keywordMatches(value, text, companion) {
    if (companion && /^\/[\s\S]+\/[a-z]*$/i.test(value)) {
        const end = value.lastIndexOf('/');
        try { return new RegExp(value.slice(1, end), value.slice(end + 1)).test(text); } catch { /* Match an invalid expression literally, as the saved browser rule does. */ }
    }
    return text.toLowerCase().includes(value.toLowerCase());
}

function activation(agent, records, generationType, random, snapshot = null) {
    const conditions = agent.conditions;
    const turn = snapshot?.groupTurn;
    if (snapshot?.groupMembers && !groupMembersAllow(conditions.groupMembers, { avatar: snapshot.avatar, narrator: turn?.narrator === true })) {
        return { active: false, draw: null };
    }
    // A Companion set to run once per turn waits for the last speaker of the group turn.
    if (turn && isNativeCompanion(agent) && turn.index < turn.speakers.length - 1
        && effectiveCompanionGroupCadence(agent, snapshot.agents?.groupCadence) === GROUP_CADENCE_TURN) return { active: false, draw: null };
    // The browser treats swipes and regenerations as normal replies. Honour
    // explicit saved types too, including records created by server clients.
    const normalReply = ['swipe', 'regenerate'].includes(generationType) && conditions.generationTypes.includes('normal');
    if (conditions.generationTypes.length && !conditions.generationTypes.includes(generationType) && !normalReply) return { active: false, draw: null };
    const draw = conditions.triggerProbability < 100 ? random() * 100 : null;
    if (draw !== null && (!Number.isFinite(draw) || draw < 0 || draw > 100)) throw fail('The Agent activation draw is invalid.');
    if (draw !== null && draw > conditions.triggerProbability) return { active: false, draw };
    const companion = isNativeCompanion(agent);
    const record = companion ? [...records.slice(1)].reverse().find(item => item.is_user && !item.is_system) : records.at(-1);
    const text = typeof record?.mes === 'string' ? record.mes : '';
    const active = !conditions.triggerKeywords.length || Boolean(text && conditions.triggerKeywords.some(key => keywordMatches(key, text, companion)));
    return { active, draw };
}

function aliases(environment, agent, text, generationType, assistantName, contextMacros = {}) {
    for (const key of ['currentmessage', 'lastmessage', 'latestmessage', 'response', 'currentresponse', 'latestresponse', 'assistantmessage']) environment.dynamicMacros[key] = text;
    // Macro lookups use lower-case names, so camel-case macros such as {{nextSpeaker}} need lower-case keys.
    Object.assign(environment.dynamicMacros, lowerCaseMacroNames(contextMacros), { assistantname: assistantName, agentname: agent.name, generationtype: generationType,
        lengthtarget: getAgentLengthTarget(agent), targetlanguage: getAgentTargetLanguage(agent) });
    return environment;
}

function savedAuthorsNote(snapshot) {
    try {
        return snapshot.authorNote ? activeRoleplayAuthorNote(snapshot.authorNote) : '';
    } catch {
        return '';
    }
}

function agentContextMacros(snapshot, mewmory = null, reference = null) {
    return buildAgentContextMacros({ mewmory, groupCards: snapshot.groupCards, groupTurn: snapshot.groupTurn, userName: snapshot.speakerNames?.user,
        charName: snapshot.speakerNames?.character, lore: reference?.lore, authorsNote: savedAuthorsNote(snapshot),
        trackers: reference ? captureTrackerState(reference.agents, reference.records?.[0]?.chat_metadata) : null,
        secretsTrackers: reference ? captureSecretsTrackerState(reference.agents, reference.records?.[0]?.chat_metadata) : null,
        continuityNotes: reference?.continuityNotes, presetPrompts: reference?.presetPrompts });
}

/** The enabled prompts of the bound Chat Completion preset; empty for Text Completion or an unreadable binding. */
export async function roleplayPresetPrompts(directories, binding, generationType, resolve = null) {
    try {
        if (!binding) return [];
        const resolveProfile = resolve ?? (await import('./profiles.js')).resolveGenerationProfile;
        const material = await resolveProfile(directories, binding);
        if (!material || material.backend && material.backend !== 'chat') return [];
        return capturePresetPrompts(mergeChatPresetSettings(material.active, material.preset), generationType);
    } catch {
        return [];
    }
}

/** The lore the main reply was built with, so Agents check the reply against the same entries. */
export function roleplayAgentLoreText(selection) {
    if (!selection) return '';
    return [selection.worldInfoBefore, selection.worldInfoAfter, ...(selection.EMEntries ?? []).map(entry => entry.content),
        ...(selection.WIDepthEntries ?? []).flatMap(entry => entry.entries), ...(selection.ANBeforeEntries ?? []), ...(selection.ANAfterEntries ?? []),
        ...Object.values(selection.outletEntries ?? {}).flat()].map(item => String(item ?? '').trim()).filter(Boolean).join('\n\n');
}

/** Manual Agent runs have no main reply selection, so scan the lore for the saved chat once and keep it with the job. */
export async function scannedAgentLoreText(context, options, agents, identity) {
    const { snapshot } = options;
    if (!snapshot.source || !agents.some(agent => usesAgentMacro(agent.prompt, ACTIVE_LORE_MACRO))) return '';
    const name = options.namespace ? `roleplay-agent-lore:${options.namespace}` : 'roleplay-agent-lore';
    const previous = readPhase(context, snapshot.account, name, identity);
    if (previous) return previous.text;
    const captured = captureRoleplayWorldInfoForAgentScan(options.base, snapshot);
    const pre = readArtifact(context.directories, context.job.id, 'roleplay-agents-pre');
    const selection = await prepareRoleplayWorldInfo(options.base, captured, { capturedNow: true, macros: options.macros,
        promptChat: (options.records ?? []).filter(message => !message.is_system).map(message => String(message.mes ?? '')).reverse(),
        promptInjections: (pre?.extensions ?? []).filter(extension => extension.scan).map(extension => extension.content) });
    await options.assertCurrent?.();
    return savePhase(context, snapshot.account, name, { identity, text: roleplayAgentLoreText(selection) }).text;
}

function evaluate(environment, text, snapshot) {
    return environment.evaluate(text, { legacy: !snapshot.experimentalMacroEngine, strictCapabilities: true });
}

/** Freeze activation and pre-prompt contributions before history preparation or World Info scanning. */
export function prepareRoleplayAgentContributions(context, { base, snapshot, records, policyRecords = records, macros, generationType, assertCurrent, random = Math.random, agentCache }) {
    if (!snapshot.agents) return null;
    records = projectPromptMediaRecords(records, snapshot.mediaPolicy, { hash: roleplayHash });
    const identity = roleplayHash({ intent: context.job.intent, agents: snapshot.agents, records, generationType });
    const completed = readPhase(context, snapshot.account, 'roleplay-agents-pre', identity);
    if (completed) return completed;
    assertCurrent();
    const agents = readRoleplayAgents(base, snapshot, agentCache);
    const decisions = readPhase(context, snapshot.account, 'roleplay-agent-activation', identity)
        ?? savePhase(context, snapshot.account, 'roleplay-agent-activation', { identity,
            decisions: agents.map(agent => ({ id: agent.id, ...activation(agent, records, generationType, random, snapshot) })) });
    const activeIds = decisions.decisions.filter(item => item.active).map(item => item.id);
    const active = agents.filter(agent => activeIds.includes(agent.id));
    const environment = createMacroEnvironment(macros, {}, { readOnly: true });
    const historyAgents = readRoleplayHistoryAgents(base, snapshot);
    const excludedIds = snapshot.agents.excludedCompanionPromptIds;
    const history = { scripts: captureAgentHistoryScripts(records, historyAgents), policies: captureCompanionHistoryPolicies(policyRecords),
        ...(excludedIds?.length ? { excludedCompanionPromptIds: excludedIds } : {}) };
    const extensions = active.filter(agent => inline(agent) && ['pre', 'both'].includes(agent.phase)
        && agent.preProcess.mode !== 'intercept' && agent.prompt.trim()).map(agent => ({
        key: `inchat_agent_${agent.id}`, name: agent.name, content: evaluate(aliases(environment, agent, '', generationType, snapshot.speakerNames?.character || '', agentContextMacros(snapshot, null, { agents, records })), agent.prompt, snapshot),
        position: agent.injection.position, depth: agent.injection.depth, role: ['system', 'user', 'assistant'][agent.injection.role], scan: agent.injection.scan,
    }));
    const feedback = prepareCompanionFeedback(active, historyAgents, records, snapshot, environment, history.policies, generationType, new Set(excludedIds));
    extensions.push(...feedback.extensions);
    return savePhase(context, snapshot.account, 'roleplay-agents-pre', { identity, intentHash: roleplayHash(context.job.intent),
        policyHash: roleplayHash(snapshot.agents), generationType, activeIds, extensions, history, trackerTags: feedback.trackerTags, trackerLineKeys: feedback.trackerLineKeys, macroState: environment.captureState() });
}

function activeAgents(context, base, snapshot, agentCache) {
    const saved = withRoleplayAccount(base, snapshot.account, () => readArtifact(context.directories, context.job.id, 'roleplay-agents-pre'));
    const { hash, ...data } = saved || {};
    if (hash !== roleplayHash(data) || data.intentHash !== roleplayHash(context.job.intent) || data.policyHash !== roleplayHash(snapshot.agents)
        || !Array.isArray(data.activeIds) || data.activeIds.some(id => !snapshot.agents.agents.some(agent => agent.id === id))) throw fail('The saved Agent activation is unavailable.');
    return { pre: saved, agents: readRoleplayAgents(base, snapshot, agentCache).filter(agent => data.activeIds.includes(agent.id)) };
}

function displaySnapshot(pre, agents, generationType) {
    const regexAgents = agents.filter(agent => inline(agent) && agent.regexScripts.length);
    return { activeAgentIds: pre.activeIds, generationType, edited: false,
        regexScriptRefs: regexAgents.flatMap(agent => buildRegexScriptRefsForAgent(agent.id, agent.regexScripts)),
        nativeRegexScripts: regexAgents.flatMap(agent => agent.regexScripts.map(script => ({ agentId: agent.id, script }))) };
}

/** Reuse the accepted display scripts even when live Agent definitions have since changed. */
export function roleplayAgentDisplaySnapshot(context, { base, snapshot, generationType, agentCache, savedOnly = false }) {
    if (!snapshot?.agents) return undefined;
    const identity = roleplayHash({ intent: context.job.intent, generationType });
    const saved = readPhase(context, snapshot.account, 'roleplay-agent-display', identity);
    if (saved) {
        if (saved.intentHash !== roleplayHash(context.job.intent)) throw fail('The saved Agent display belongs to a different request.');
        return saved.display;
    }
    // Older paid replies may predate this artifact. Finishing one must not
    // require the live definitions that its failed postprocessing already refused.
    if (savedOnly) return undefined;
    const { pre, agents } = activeAgents(context, base, snapshot, agentCache);
    return savePhase(context, snapshot.account, 'roleplay-agent-display', { identity, intentHash: roleplayHash(context.job.intent),
        display: displaySnapshot(pre, agents, generationType) }).display;
}

function unwrap(value) {
    let text = String(value || '').trim();
    for (let index = 0; index < 8; index++) {
        const match = text.match(/^<(assistant_response|context)>\s*([\s\S]*?)\s*<\/\1>$/i);
        if (!match) break;
        text = match[2].trim();
    }
    return text;
}

/** Proofreader's species notes, read only from the frozen snapshot of the speaker's card and persona. */
function characterContextFor(agent, snapshot, generationType, intercept, skip) {
    const mode = agent.postProcess?.promptTransformMode === 'append' ? 'append' : 'rewrite';
    if (skip || isTranslatorAgent(agent) || !shouldIncludePromptTransformCharacterContext(agent, { mode, generationType, intercept })) return '';
    const global = snapshot?.global ?? {};
    const char = String(snapshot?.speakerNames?.character ?? '').trim();
    const user = String(snapshot?.speakerNames?.user ?? '').trim();
    const card = { name: char || 'Character', label: 'speaker', texts: [global.characterDescription, global.characterPersonality] };
    const persona = { name: user || 'User', label: 'user persona', texts: [global.personaDescription] };
    const sources = generationType === 'impersonate' ? [{ ...persona, label: 'speaker, user persona' }, { ...card, label: 'character' }] : [card, persona];
    return formatPromptTransformCharacterContext(buildPromptTransformCharacterContext(sources,
        { resolve: value => resolveCharacterContextNames(value, { char, user }) }));
}

function messagesFor(agent, text, prompt, generationType, assistantName, format, intercept, recentChat = '', characterContext = '') {
    if (intercept) {
        const post = agent.preProcess.interceptTiming === 'post-main-generation';
        const instruction = post
            ? 'You are modifying an assistant response after the main model has generated it and before it is displayed or saved. Return ONLY the requested replacement, wrapper, or patch. Do not add explanations or markdown fences.'
            : 'You are modifying the complete outgoing context before the main model runs. Return ONLY the requested replacement, wrapper, or patch. When replacing chat context, return the entire valid JSON message array, including any tool calls and results. Do not add explanations or markdown fences.';
        return [{ role: 'system', content: `${prompt}\n\n${instruction}` }, { role: 'user', content: post
            ? `Generation type: ${generationType}\n\nMain model output:\n<assistant_response>\n${text}\n</assistant_response>`
            : `Generation type: ${generationType}\nContext format: ${format === 'chat' ? 'chat JSON' : 'text'}\n\n<context>\n${text}\n</context>` }];
    }
    const instruction = agent.postProcess.promptTransformMode === 'append'
        ? 'Return ONLY the new content to append. Do not repeat, rewrite or summarise the original response. Do not include explanations or markdown fences.'
        : 'Return ONLY the final rewritten response. If no changes are needed, return the original response verbatim. Do not include explanations or markdown fences.';
    const label = generationType === 'impersonate' ? 'Current impersonation text' : generationType === 'companion_output' ? 'Current companion note' : 'Current assistant response';
    const recent = recentChat ? `Recent chat, oldest first. Read-only context: do not rewrite, repeat, or return it.\n<recent_chat>\n${recentChat}\n</recent_chat>\n\n` : '';
    return [{ role: 'system', content: `${prompt}\n\n${instruction}` }, { role: 'user', content: `Assistant name: ${assistantName}\nGeneration type: ${generationType}\n\n${recent}${characterContext}${label}:\n<assistant_response>\n${text}\n</assistant_response>` }];
}

async function modelRun(context, options, agent, text, name, intercept = false, format = 'text') {
    const { base, snapshot, macros, generationType, assertCurrent, generate } = options;
    const { effect, source, request } = context.job.intent;
    const records = options.records ?? [];
    const isNote = options.companionAgent || request?.agent?.mode === 'companion-output';
    const endIndex = !isNote && ['continue', 'agent'].includes(effect) && Number.isInteger(source?.message?.index)
        ? source.message.index + 1 : records.length;
    const recentChatFor = item => intercept ? '' : buildPromptTransformRecentChat(records.slice(1, endIndex), item.postProcess.promptTransformContextMessages, unwrap,
        { skipUserMessages: item.postProcess.promptTransformSkipUserMessages });
    const postTransform = !intercept && !options.thinkingRecovery;
    const batch = options.postBatch;
    const isRefusal = output => snapshot.agents.refusalGuard !== false && isLikelyPromptTransformRefusal(unwrap(output), text);
    const beforeReply = intercept && agent.preProcess.interceptTiming !== 'post-main-generation';
    const send = () => runAgentModelStep(context, { base, account: snapshot.account, name, beforeReply,
        // A refused attempt moves to the next fallback connection in every Agent phase; the last refusal keeps the original text.
        fallbackOnRefusal: true, acceptOutput: output => batch ? batch.accepts(unwrap(output), isRefusal) : !isRefusal(output),
        ...(postTransform ? { isEmptyOutput: output => !unwrap(output) } : {}),
        diagnostic: { id: agent.id, sourceTemplateId: agent.sourceTemplateId, synthesis: Boolean(options.synthesisMessages),
            phase: options.synthesisMessages ? 'synthesis' : name.includes(':repair:') ? 'repair' : beforeReply ? 'pre' : 'post' },
        identity: roleplayHash({ intent: context.job.intent, agent: snapshot.agents.agents.find(item => item.id === agent.id), text, intercept, format, generationType,
            ...(batch ? { batch: batch.agents.map(member => snapshot.agents.agents.find(item => item.id === member.id)) } : {}),
            ...(options.synthesisMessages ? { synthesisMessages: options.synthesisMessages } : {}), ...(options.thinkingRecovery ? { thinkingRecovery: true } : {}) }),
        binding: agent.binding || options.binding, modelOverride: agent.binding ? agent.modelOverride : '', fallbacks: agent.fallbacks,
        partialPrefill: snapshot.agents.kimiPartialPrefill,
        maxTokens: batch ? agentTokenLimit(batch.agents.reduce((sum, item) => sum + item.postProcess.promptTransformMaxTokens, 0))
            : intercept ? agent.preProcess.maxTokens : agent.postProcess.promptTransformMaxTokens,
        macros, tokenizer: snapshot.tokenizer, fallbackContext: snapshot.maxContext, assertCurrent, generate,
        buildMessages: environment => {
            if (options.synthesisMessages) return appendHelperPrefillMessages(options.synthesisMessages, snapshot.agents.helperPrefill);
            const contextMacros = agentContextMacros(snapshot, options.mewmory, options.agentReference);
            const taskFor = item => {
                aliases(environment, item, text, generationType, options.assistantName, contextMacros);
                return { prompt: evaluate(environment, item.prompt, snapshot), recentChat: recentChatFor(item),
                    characterContext: characterContextFor(item, snapshot, generationType, intercept, isNote || options.thinkingRecovery) };
            };
            if (batch) return appendHelperPrefillMessages(batch.messages(taskFor, text, options.assistantName, generationType), snapshot.agents.helperPrefill);
            const { prompt, recentChat, characterContext } = taskFor(agent);
            if (options.thinkingRecovery) return appendHelperPrefillMessages(buildThinkingRecoveryMessages(prompt,
                { reasoning: text, assistantName: options.assistantName, generationType, recentChat, continuation: options.thinkingRecovery === 'continue', prefix: options.continuationPrefix ?? '', toolResults: options.toolResults ?? '' }), snapshot.agents.helperPrefill);
            return appendHelperPrefillMessages(messagesFor(agent, text, prompt, generationType, options.assistantName, format, intercept, recentChat, characterContext), snapshot.agents.helperPrefill);
        } }).catch(error => {
        // An exhausted parallel peer contributes no edit; its successful siblings still apply.
        // Synthesis is one combined edit and must retain its existing failure contract.
        if (postTransform && !options.synthesisMessages && ['parallel', 'single'].includes(snapshot.agents.appendMode)
            && error?.code === 'GENERATION_BLOCKED' && error.generationOutcome?.status === 'blocked') {
            return { refused: true, text: '', model: '', completedAt: Date.now(), hash: null };
        }
        if (!isRoleplayAgentStop(error)) throw error;
        return { stopped: true, text: '', model: '', completedAt: Date.now(), hash: null };
    });
    const result = batch ? await batch.run(agent, send, 'text', unwrap) : await send();
    const outputText = result.lengthLimited ? '' : unwrap(result.text);
    // A refusal never replaces the text it was asked to work on.
    const refused = result.refused || isRefusal(outputText);
    return { agentId: agent.id, agentName: agent.name, order: agent.injection.order,
        outputText: refused ? '' : outputText, rawText: refused ? '' : result.lengthLimited ? '' : String(result.text ?? ''),
        status: result.stopped ? 'stopped' : result.lengthLimited ? 'length-limited' : refused ? 'refused' : result.text.trim() ? 'done' : 'empty',
        ...(result.batchError ? { status: 'error', error: result.batchError } : {}),
        profileLabel: result.fallbackLabel || result.profileId || 'Main model', modelLabel: result.model, timestamp: result.completedAt, modelHash: result.hash };
}

function interceptResult(original, output, agent, format) {
    const settings = agent.preProcess;
    if (!output) return original;
    if (format === 'chat') {
        if (settings.applyMode === 'replace') {
            let parsed;
            try { parsed = JSON.parse(output.replace(/^```(?:json)?\s*|\s*```$/g, '')); } catch { throw fail('The Agent did not return a complete chat context.'); }
            if (!Array.isArray(parsed) || !parsed.length) throw fail('The Agent did not return a complete chat context.');
            validateRoleplayToolHistory(parsed);
            const images = new Set(original.flatMap(message => Array.isArray(message.content) ? message.content.filter(part => part.type === 'image_url').map(part => JSON.stringify(part)) : []));
            if (parsed.some(message => Array.isArray(message.content) && message.content.some(part => part.type === 'image_url' && !images.has(JSON.stringify(part))))) throw fail('An Agent replacement introduced an unbound image.');
            return parsed;
        }
        const content = settings.applyMode === 'patch' ? `${settings.patchStartTag}\n${output}\n${settings.patchEndTag}` : `${settings.wrapPrefix}${output}${settings.wrapSuffix}`;
        const message = { role: ['system', 'user', 'assistant'][agent.injection.role], content };
        return settings.wrapPosition === 'before' ? [message, ...original] : [...original, message];
    }
    if (settings.applyMode === 'replace') return output;
    if (settings.applyMode === 'patch') return join(original, `${settings.patchStartTag}\n${output}\n${settings.patchEndTag}`);
    const addition = `${settings.wrapPrefix}${output}${settings.wrapSuffix}`;
    return settings.wrapPosition === 'before' ? join(addition, original) : join(original, addition);
}

/** Intercept a complete prepared request, or the saved main response, using ordered saved steps. */
export async function runRoleplayAgentInterceptors(context, options) {
    if (options.snapshot?.mediaPolicy) options = { ...options,
        records: projectPromptMediaRecords(options.records, options.snapshot.mediaPolicy, { hash: roleplayHash }),
        ...(options.metadataRecords ? { metadataRecords: projectPromptMediaRecords(options.metadataRecords, options.snapshot.mediaPolicy, { hash: roleplayHash }) } : {}) };
    const { base, snapshot, timing = 'pre-generation', format = 'text', value } = options;
    if (!snapshot.agents) return { value, runs: [] };
    const identity = roleplayHash({ intent: context.job.intent, timing, format, value });
    const name = `roleplay-agent-intercepts:${timing}`;
    const { agents } = activeAgents(context, base, snapshot, options.agentCache);
    const selected = agents.filter(agent => inline(agent) && ['pre', 'both'].includes(agent.phase) && agent.preProcess.mode === 'intercept'
        && agent.preProcess.interceptTiming === timing && agent.prompt.trim());
    if (timing === 'pre-generation' && options.mewmory && selected.some(agent => ['full-mewmory', 'mewmory-facts', 'mewmory-interview'].some(name => usesAgentMacro(agent.prompt, name)))) options.mewmory.mewmoryMacrosUsed = true;
    const completed = readPhase(context, snapshot.account, name, identity);
    if (completed) return completed;
    if (selected.length && timing === 'post-main-generation' && snapshot.agents.reviewPostMain && !roleplayAgentsStopped(context)) {
        const approval = requireJobApproval(context, { account: snapshot.account, key: 'post-main-interceptors', choices: ['continue', 'skip'],
            proposal: { title: 'Review the main reply before its configured interceptors', response: value, agents: selected.map(agent => ({ id: agent.id, name: agent.name })) } });
        if (approval.decision === null) return { waiting: true, approval };
        if (approval.decision === 'skip') return savePhase(context, snapshot.account, name, { identity, value, runs: [], skipped: true });
    }
    if (selected.some(agent => [TRACKER_STATE_MACRO, SECRETS_TRACKER_MACRO].some(macro => usesAgentMacro(agent.prompt, macro)))) {
        options = { ...options, agentReference: { ...options.agentReference, agents: readRoleplayAgents(base, snapshot, options.agentCache), records: options.metadataRecords ?? options.records } };
    }
    // Agents get the reply from before the person's regex rules, which then run once on what comes back.
    const source = options.beforeRegex ?? value;
    let current = structuredClone(source);
    const runs = [];
    for (const agent of selected) {
        if (roleplayAgentsStopped(context)) break;
        const beforeText = format === 'chat' ? JSON.stringify(current) : current;
        const run = await modelRun(context, options, agent, beforeText, `intercept:${timing}:${agent.id}`, true, format);
        current = interceptResult(current, run.outputText, agent, format);
        const afterText = format === 'chat' ? JSON.stringify(current) : current;
        runs.push({ ...run, beforeText, afterText, changed: beforeText !== afterText, timing, contextFormat: format, applyMode: agent.preProcess.applyMode });
    }
    if (options.beforeRegex !== undefined) current = current === source ? value : options.applyRegex(current);
    return savePhase(context, snapshot.account, name, { identity, value: current, runs });
}

function prepend(agent, text) {
    return ['tpl-scene-tracker', 'tpl-time-tracker'].includes(agent.sourceTemplateId) || /^(?:\[|\()(?:SCENE|TIME)\|/i.test(text.trim());
}

/** Save the complete post-pass result; a failed parallel peer never discards acknowledged siblings. */
export function roleplayAgentOutputBaseline(value, pre) {
    return stripSavedAuxiliaryTrackerEchoes(value, pre?.trackerTags ?? [], [], pre?.trackerLineKeys ?? []);
}

// Old paid steps include preceding append blocks in later inputs. Keep their
// original ordering and exact merge rules instead of invalidating those receipts.
async function runLegacyPromptTransformStages({ agents, text, isAppend, runRewrite, runAppend }) {
    for (const stage of planPromptTransformStages(agents, { isAppend })) {
        if (stage.type === 'rewrite') {
            const outcome = await runRewrite(stage.agents[0], text);
            if (typeof outcome?.text === 'string') text = outcome.text;
            if (outcome?.stop) break;
        } else {
            const outcome = await runAppend(stage.agents, text);
            if (outcome?.stop) break;
            const before = [], after = [];
            for (const { agent, text: output } of outcome?.outputs ?? []) {
                if (!output) continue;
                const blocks = prepend(agent, output) ? before : after;
                if (!blocks.includes(output)) blocks.push(output);
            }
            text = join(join(before.reduce(join, ''), text), after.reduce(join, ''));
        }
    }
    return { draft: { body: text, before: [], after: [] } };
}

const UNSAFE_RECOVERY_CODES = new Set(['PROVIDER_OUTCOME_UNKNOWN', 'ROLEPLAY_AGENT_RECOVERY', 'ROLEPLAY_RECOVERY_REQUIRED', 'ROLEPLAY_SOURCE_CHANGED', 'ROLEPLAY_AGENT_SOURCE_CHANGED']);

/**
 * Record a parallel append Agent that failed with a known outcome, so its siblings'
 * finished edits still apply. Stops, changed sources and requests whose result is
 * unknown keep the whole-pass failure path, which retries once and never repeats a
 * request that may have been paid for.
 */
function failedParallelAppendRun(context, agent, error) {
    if (context.signal?.aborted || error?.name === 'AbortError' || isRoleplayAgentStop(error)
        || UNSAFE_RECOVERY_CODES.has(error?.code) || String(error?.code ?? '').startsWith('ROLEPLAY_')
        || unresolvedProviderStep(context.directories, context.job.id, { scope: context.providerScope })) throw error;
    const message = String(error?.message ?? error);
    console.warn(`[Agents] ${agent.name} failed; the other parallel Agents' edits are kept.`, message);
    return { agentId: agent.id, agentName: agent.name, order: agent.injection.order, outputText: '', rawText: '', status: 'error', error: message,
        profileLabel: '', modelLabel: '', timestamp: Date.now(), modelHash: null };
}

/**
 * Writes the reply for a completed generation that returned only thinking.
 * Runs once per job and identity; a failure is saved as an empty text so a
 * restart reports it instead of paying for the same request again.
 */
export async function runRoleplayThinkingRecovery(context, options) {
    const { base, snapshot, records, reasoning, generationType } = options;
    if (!snapshot.agents || typeof reasoning !== 'string' || !reasoning.trim()) return null;
    const agents = options.manualAgentId ? readRoleplayAgents(base, snapshot, options.agentCache)
        .filter(agent => agent.id === options.manualAgentId) : activeAgents(context, base, snapshot, options.agentCache).agents;
    const agent = agents.find(isThinkingRecoveryAgent);
    if (!agent || !agent.prompt.trim()) return null;
    const continuation = options.continuation === true;
    const toolResults = options.toolResults ?? '';
    const identity = roleplayHash({ intent: context.job.intent, reasoning, generationType, agent, continuation, toolResults, prefix: continuation ? options.continuationPrefix ?? '' : '' });
    const phaseName = 'roleplay-thinking-recovery';
    const saved = readPhase(context, snapshot.account, phaseName, identity);
    if (saved) return saved;
    if (roleplayAgentsStopped(context)) return null;
    const usesTrackers = usesAgentMacro(agent.prompt, TRACKER_STATE_MACRO) || usesAgentMacro(agent.prompt, SECRETS_TRACKER_MACRO);
    const usesPresetPrompts = usesAgentMacro(agent.prompt, PRESET_PROMPTS_MACRO);
    const agentReference = { lore: options.activeLore ?? '', agents: usesTrackers ? readRoleplayAgents(base, snapshot, options.agentCache) : [],
        records: options.metadataRecords ?? records, continuityNotes: '',
        presetPrompts: usesPresetPrompts ? options.presetPrompts ?? await roleplayPresetPrompts(context.directories, options.binding, generationType, options.resolvePresetProfile) : null };
    let run;
    try {
        run = await modelRun(context, { ...options, agentReference, toolResults, thinkingRecovery: continuation ? 'continue' : true }, agent, reasoning, 'thinking-recovery');
    } catch (error) {
        // A cancelled job, a stop, or a source/recovery error keeps its own error. A paid request whose outcome is
        // already marked unknown is never repeated, because repeating it could bill twice.
        if (context.signal?.aborted || error?.name === 'AbortError' || roleplayAgentsStopped(context) || UNSAFE_RECOVERY_CODES.has(error?.code)) throw error;
        // Every other failure, including a raw network error such as TypeError('fetch failed'), is saved once as this
        // phase's failure. The job then takes the existing no-answer path and the request is not sent again.
        run = { status: 'error', rawText: '', outputText: '', profileLabel: '', modelLabel: '', timestamp: Date.now(), modelHash: null, error: String(error?.message ?? error) };
    }
    if (run.status === 'stopped') return null;
    const text = cleanThinkingRecoveryOutput(run.rawText, { status: run.status, reasoning, continuation, refusalGuard: snapshot.agents.refusalGuard !== false });
    // The keeper reads this phase after a later failure, so it records the job, the thinking it was written from and the agent that wrote it.
    return savePhase(context, snapshot.account, phaseName, { identity, intentHash: roleplayHash(context.job.intent), reasoning, continuation,
        agentId: agent.id, agentName: agent.name, text, status: text ? 'done' : run.status, error: run.error ?? null,
        profileLabel: run.profileLabel, modelLabel: run.modelLabel, timestamp: run.timestamp, modelHash: run.modelHash });
}

/** Reads a finished Post-Gen model run in the browser runner's result words. */
function postProgressStatus(run, body, append) {
    switch (run?.status) {
        case 'done': return (append ? String(run.outputText ?? '').trim() : String(run.outputText ?? '').trim() !== String(body ?? '').trim()) ? 'changed' : 'unchanged';
        case 'refused': return 'refused';
        case 'length-limited': return 'truncated';
        case 'empty': return 'empty-response';
        case 'stopped': return 'cancelled';
        default: return 'error';
    }
}

/**
 * Live Post-Gen Agent progress for the reply preview. Each change sends a fresh
 * plain object, so a reconnecting page reads the latest state from one field.
 * A broken observer never fails the paid Agent work it reports on.
 */
function createPostProgressTracker(agents, emit) {
    if (typeof emit !== 'function' || !agents.length) return null;
    let phase = 'running';
    const entries = new Map(agents.map(agent => [agent.id, { id: agent.id, name: agent.name, status: 'pending' }]));
    const publish = () => {
        try {
            emit({ phase, agents: [...entries.values()].map(entry => ({ ...entry })) });
        } catch { /* Progress is display only. */ }
    };
    const set = (id, status, error, nextPhase = phase) => {
        const entry = entries.get(id);
        const changed = Boolean(entry) && (entry.status !== status || Boolean(error));
        if (!changed && phase === nextPhase) return;
        phase = nextPhase;
        if (changed) {
            entry.status = status;
            if (error) entry.error = String(error).slice(0, 500);
            else delete entry.error;
        }
        publish();
    };
    publish();
    return {
        running: id => set(id, 'running', '', 'running'),
        settle: (id, run, body, append) => set(id, postProgressStatus(run, body, append), run?.status === 'error' ? run.error : ''),
        failed: (id, error) => set(id, 'error', String(error?.message ?? error ?? '')),
        combining: () => {
            if (phase === 'combining') return;
            phase = 'combining';
            publish();
        },
        finish: next => {
            phase = next;
            for (const entry of entries.values()) {
                if (entry.status === 'pending' || entry.status === 'running') entry.status = 'cancelled';
            }
            publish();
        },
    };
}

/** Runs one Post-Gen model step and records its chip, keeping a thrown error unchanged for the caller. */
async function trackedPostRun(progress, agent, body, append, run) {
    progress?.running(agent.id);
    let result;
    try {
        result = await run();
    } catch (error) {
        progress?.failed(agent.id, error);
        throw error;
    }
    progress?.settle(agent.id, result, body, append);
    return result;
}

function postprocessingPlan(context, account, phaseName, identity, selected, modelName) {
    const name = `${phaseName}:plan`;
    const saved = readPhase(context, account, name, identity);
    if (saved) {
        if (![1, 2, 3].includes(saved.version)) throw fail('The saved Agent postprocessing plan is unsupported.');
        return saved.version;
    }
    const started = withRoleplayAccount({ owner: context.owner, directories: context.directories }, account, () =>
        selected.some(agent => ['input', 'result'].some(part =>
            readArtifact(context.directories, context.job.id, `agent-model:${modelName(agent.id)}:${part}`) !== undefined)));
    // Persist the choice before any new call, so another interruption cannot
    // mistake a new synthesis run for a pre-upgrade run.
    return savePhase(context, account, name, { identity, version: started ? 1 : 3 }).version;
}

export async function runRoleplayAgentPostprocessing(context, options) {
    const { base, snapshot, records, value, generationType, macros } = options;
    const originalMetadataRecords = options.metadataRecords ?? records;
    if (!snapshot.agents) return { text: value, extra: {}, metadata: {}, runs: [] };
    const phaseName = options.namespace ? `roleplay-agent-post:${options.namespace}` : 'roleplay-agent-post';
    // The identity ignores Dialogue Colors markup, so a recolour while the Agents run resumes the same phase.
    // A job saved before that change resumes with the identity it saved.
    const identity = savedPhaseIdentity(context, snapshot.account, [phaseName, `${phaseName}:plan`,
        options.namespace ? `roleplay-agent-lore:${options.namespace}` : 'roleplay-agent-lore'], [
        roleplayHash({ intent: context.job.intent, records: roleplayFollowRecords(records), value, generationType }),
        roleplayHash({ intent: context.job.intent, records, value, generationType }),
    ]);
    const completed = readPhase(context, snapshot.account, phaseName, identity);
    if (completed) return completed;
    const active = activeAgents(context, base, snapshot, options.agentCache);
    const pre = active.pre;
    const companionOutput = Boolean(options.companionAgent);
    const targetIds = companionOutput ? [options.companionAgent.id, options.companionAgent.sourceTemplateId].filter(Boolean) : [];
    const manual = Boolean(options.manualAgentIds);
    // The recovery Agent only writes a reply that was missing, so it never runs as a normal post pass.
    const definitions = (companionOutput || manual ? readRoleplayAgents(base, snapshot, options.agentCache) : active.agents)
        .filter(agent => !isThinkingRecoveryAgent(agent));
    const agents = manual ? definitions.filter(agent => options.manualAgentIds.includes(agent.id) && !isNativeCompanion(agent))
        : companionOutput ? definitions.filter(agent => inline(agent) && agent.id !== options.companionAgent.id
            && agent.conditions.runOnCompanionOutputs && (!agent.conditions.companionOutputTargetAgentIds.length || agent.conditions.companionOutputTargetAgentIds.some(id => targetIds.includes(id)))) : definitions;
    // No inline Agent targets this note: there is no regex or transform to run,
    // so skip the media projection, plan artifact and extra saves entirely.
    if (companionOutput && !agents.length) return { text: value, extra: {}, metadata: {}, runs: [] };
    options = { ...options, records: projectPromptMediaRecords(records, snapshot.mediaPolicy, { hash: roleplayHash }),
        ...(options.metadataRecords ? { metadataRecords: projectPromptMediaRecords(options.metadataRecords, snapshot.mediaPolicy, { hash: roleplayHash }) } : {}) };
    const selected = agents.filter(agent => (manual || inline(agent) && agent.postProcess.promptTransformEnabled
        && (companionOutput || ['post', 'both'].includes(agent.phase)) && agent.prompt.trim()
        && (companionOutput || outputStages.has(generationType) || generationType === 'impersonate' && (agent.conditions.runOnImpersonate || agent.sourceTemplateId === 'tpl-prose-polisher')))
        && agent.prompt.trim() && (!options.repairTrackers || agent.postProcess.enabled && agent.postProcess.promptTransformEnabled && ['post', 'both'].includes(agent.phase) && agent.postProcess.type !== 'extract'));
    const baseline = companionOutput || manual ? value : roleplayAgentOutputBaseline(value, pre);
    const modelName = id => `${options.namespace ? options.namespace + ':' : ''}post:${id}`;
    const version = postprocessingPlan(context, snapshot.account, phaseName, identity, selected, modelName);
    const usesTrackers = selected.some(agent => [TRACKER_STATE_MACRO, SECRETS_TRACKER_MACRO].some(macro => usesAgentMacro(agent.prompt, macro)));
    const usesContinuityNotes = selected.some(agent => usesAgentMacro(agent.prompt, CONTINUITY_NOTES_MACRO));
    const referenceAgents = usesTrackers || usesContinuityNotes ? readRoleplayAgents(base, snapshot, options.agentCache) : [];
    const usesPresetPrompts = selected.some(agent => usesAgentMacro(agent.prompt, PRESET_PROMPTS_MACRO));
    options = { ...options, agentReference: { lore: options.activeLore ?? await scannedAgentLoreText(context, options, selected, identity),
        agents: usesTrackers ? referenceAgents : [], records: options.metadataRecords ?? options.records,
        continuityNotes: usesContinuityNotes ? latestContinuityNotes(records, referenceAgents) : '',
        presetPrompts: usesPresetPrompts ? options.presetPrompts ?? await roleplayPresetPrompts(context.directories, options.binding, generationType, options.resolvePresetProfile) : null } };
    let postFailed = false;
    const runs = [];
    const single = snapshot.agents.appendMode === 'single';
    const parallel = single || snapshot.agents.appendMode === 'parallel';
    const failedPostRun = run => run.status !== 'done' && !(parallel && run.status === 'refused');
    // Run together shares one provider scope, so rewrite and append steps can be in flight at once.
    const scope = parallel ? { ...context, providerScope: context.providerScope ?? createProviderScope(context) } : context;
    const batches = single && version === 3 && !options.repairTrackers ? postPromptBatches(selected.filter(agent => !isTranslatorAgent(agent)),
        agent => roleplayHash([agent.binding ?? options.binding, agent.binding ? agent.modelOverride : '', agent.fallbacks]),
        agent => agent.postProcess.promptTransformMode === 'append') : null;
    const runPost = (agent, body) => {
        const postBatch = batches?.get(agent);
        const id = postBatch ? `batch:${roleplayHash(postBatch.agents.map(item => item.id))}` : agent.id;
        return modelRun(scope, { ...options, postBatch }, agent, body, modelName(id));
    };
    const runStages = version === 1 ? runLegacyPromptTransformStages : version === 2 ? runOrderedPromptTransformStages : runPromptTransformStages;
    // Only the normal reply pass shows the Agent changes toast; Companion notes and manual runs have their own UI.
    const progress = !companionOutput && !manual && !options.repairTrackers ? createPostProgressTracker(
        selected.filter(agent => agent.postProcess.promptTransformShowNotifications !== false), options.onAgentProgress) : null;
    const { draft } = await runStages({
        // The model step checks for saved results before honouring Stop. Walk
        // the stages even on a save-only pass so completed work is retained.
        agents: selected, text: baseline, parallel, isPrepend: prepend,
        onProgress: draft => {
            try {
                options.onTextProgress?.({ text: composePromptTransformDraft(draft, join),
                    extra: { inChatAgents: displaySnapshot(pre, agents, generationType), inChatAgentPromptRuns: [...runs] } });
            } catch { /* A display observer cannot invalidate a paid Agent result. */ }
        },
        isAppend: agent => agent.postProcess.promptTransformMode === 'append',
        isFinalPass: isTranslatorAgent,
        runRewrite: async (agent, body) => {
            const run = await trackedPostRun(progress, agent, body, false, () => runPost(agent, body));
            // The Continuity Companion is told what the Corrector fixed, so it does not report those slips again.
            const corrections = !companionOutput && isContinuityCorrector(agent) && run.outputText ? { corrections: describeTextCorrections(body, run.outputText) } : {};
            runs.push({ ...run, ...corrections, mode: 'rewrite' });
            if (companionOutput && failedPostRun(run)) { postFailed = true; return { stop: true }; }
            return run.outputText ? { text: run.outputText } : {};
        },
        runAppend: async (batch, body, onProgress = () => {}) => {
            let results;
            const completed = new Map();
            const runAppend = async item => {
                const run = await trackedPostRun(progress, item, body, true, () => runPost(item, body));
                completed.set(item.id, run);
                onProgress(batch.filter(agent => completed.has(agent.id)).map(agent => ({ agent, text: completed.get(agent.id).outputText })));
                return run;
            };
            if (parallel) {
                const settled = await Promise.allSettled(batch.map(runAppend));
                // Companion notes and manual runs keep their all-or-nothing contract.
                const failed = (companionOutput || manual) && settled.find(item => item.status === 'rejected');
                if (failed) throw failed.reason;
                results = settled.map((item, offset) => item.status === 'fulfilled' ? item.value
                    : failedParallelAppendRun(scope, batch[offset], item.reason));
            } else {
                results = [];
                for (const item of batch) results.push(await runAppend(item));
            }
            runs.push(...results.map(run => ({ ...run, mode: 'append' })));
            if (companionOutput && results.some(failedPostRun)) { postFailed = true; return { stop: true }; }
            return { outputs: results.map((run, offset) => ({ agent: batch[offset], text: run.outputText })) };
        },
        runSynthesis: async (original, rewrites, draft) => {
            const agent = rewrites.at(-1).agent;
            const synthesisAgent = { ...agent, postProcess: { ...agent.postProcess,
                promptTransformMaxTokens: Math.max(...rewrites.map(item => item.agent.postProcess.promptTransformMaxTokens)) } };
            // Combining stays lit until the pass finishes or a final-pass Agent starts, so the label never blinks off in between.
            progress?.combining();
            const run = await modelRun(scope, { ...options, synthesisMessages: buildPromptTransformSynthesisMessages(original, rewrites, draft) },
                synthesisAgent, original, `${options.namespace ? options.namespace + ':' : ''}post-synthesis`);
            runs.push({ ...run, agentName: 'Combined reply', mode: 'synthesis' });
            if (run.status === 'stopped') return { stop: true };
            if (run.status !== 'done') throw roleplayError('ROLEPLAY_AGENT_SYNTHESIS', uiText('The combined Agent reply was empty or cut short. The original reply was kept.'), 409);
            return { text: run.outputText };
        },
    });
    const batchFailed = single && runs.some(run => run.status === 'error') && !runs.some(run => run.status === 'done');
    progress?.finish(roleplayAgentsStopped(context) ? 'stopped' : batchFailed ? 'failed' : 'done');
    const agentOrder = new Map(selected.map((agent, index) => [agent.id, index]));
    runs.sort((left, right) => agentOrder.get(left.agentId) - agentOrder.get(right.agentId));
    let text = composePromptTransformDraft(draft, join);
    // A rewrite trims its output, which would glue a joined chunk onto the earlier turn. The chunk's own leading whitespace
    // replaces whatever the pass returned, so the saved post text is the text the proof and the delivered reply both use.
    if (options.continuationChunk && !companionOutput) text = String(baseline ?? '').match(/^\s*/)[0] + text.replace(/^\s+/, '');
    const utilities = agents.filter(agent => inline(agent) && agent.postProcess.enabled
        && (['post', 'both'].includes(agent.phase) || agent.postProcess.type === 'extract'));
    const buildPostMetadataAndExtra = () => {
        const trackerRecords = structuredClone(originalMetadataRecords);
        const effect = context.job.intent.effect;
        if (['continue', 'swipe', 'agent'].includes(effect) && context.job.intent.source?.message) trackerRecords[context.job.intent.source.message.index + 1].mes = text;
        else if (effect === 'replace' && context.job.intent.source?.range) trackerRecords.splice(context.job.intent.source.range.start + 1, context.job.intent.source.range.count, { mes: text, is_user: false });
        else trackerRecords.push({ mes: text, is_user: false });
        const metadata = generationType === 'impersonate' ? {} : reconcileAgentTrackerMetadata(utilities, trackerRecords);
        const extra = { inChatAgentPromptRuns: runs, inChatAgents: displaySnapshot(pre, agents, generationType) };
        if (options.recordHistory !== false) {
            const previous = agentMessageExtra(records.at(-1), 'inChatAgentTransformHistory');
            const isContinue = effect === 'continue' || generationType === 'continue';
            const history = agentTransformHistory(previous, baseline, { linkContinuation: isContinue });
            if (text !== baseline) {
                const changedRuns = runs.filter(run => run.status === 'done' && run.outputText);
                const historyRuns = changedRuns.length ? changedRuns : runs;
                extra.inChatAgentTransformHistory = [...history, { agentId: historyRuns.at(-1)?.agentId || '', agentName: historyRuns.map(run => run.agentName).join(', '),
                    mode: 'combined', order: historyRuns.at(-1)?.order ?? 0, profileLabel: historyRuns.at(-1)?.profileLabel || '', modelLabel: historyRuns.at(-1)?.modelLabel || '',
                    beforeText: baseline, afterText: text, timestamp: Date.now() }].slice(-10);
                extra.inChatAgentTransformRedo = [];
            } else if (isContinue && history.length) {
                extra.inChatAgentTransformHistory = history;
            }
        }
        return { metadata, extra };
    };
    if (roleplayAgentsStopped(context)) {
        if (!companionOutput && text !== baseline) {
            const { metadata, extra } = buildPostMetadataAndExtra();
            return savePhase(context, snapshot.account, phaseName, { identity, baseline, text,
                extra, metadata, runs, stopped: true });
        }
        return savePhase(context, snapshot.account, phaseName, { identity, baseline, text,
            extra: { inChatAgentPromptRuns: runs, ...(!companionOutput ? { inChatAgents: displaySnapshot(pre, agents, generationType) } : {}) }, metadata: {}, runs, stopped: true });
    }
    const allRefused = runs.length > 0 && runs.every(run => run.status === 'refused');
    if (companionOutput && (postFailed || allRefused) || manual && !options.repairTrackers
        && (allRefused || runs.some(run => run.status === 'length-limited' || single && run.status === 'error' || !parallel && run.status === 'refused'))) {
        return savePhase(context, snapshot.account, phaseName, { identity, text: value, extra: {}, metadata: {}, runs, failed: true });
    }
    const environment = createMacroEnvironment(macros, {}, { readOnly: true });
    if (options.repairTrackers) {
        for (const agent of utilities.filter(item => item.postProcess.type === 'extract' && item.postProcess.extractVariable)) {
            aliases(environment, agent, text, generationType, options.assistantName, agentContextMacros(snapshot, options.mewmory, options.agentReference));
            const displayOptions = { characterOverride: options.assistantName,
                substituteParamsFn: (input, extra = {}) => environment.evaluate(input, { legacy: !snapshot.experimentalMacroEngine,
                    strictCapabilities: true, postProcess: extra.postProcessFn }),
                substituteParamsExtendedFn: (input, _extra, postProcess) => environment.evaluate(input, { legacy: !snapshot.experimentalMacroEngine,
                    strictCapabilities: true, postProcess }) };
            const inspection = inspectTrackerRepairState(agent, text, displayOptions);
            if (inspection.status === 'valid') continue;
            const reordered = repairTrackerFieldOrder(agent, text);
            if (reordered !== text && inspectTrackerRepairState(agent, reordered, displayOptions).status === 'valid') {
                text = reordered;
                continue;
            }
            if (inspection.blocks.some(block => !block.replaceable) || !agent.prompt.trim()) {
                runs.push({ agentId: agent.id, agentName: agent.name, mode: 'tracker-repair', status: 'error', changed: false,
                    error: 'The tracker has no clear boundaries or repair instructions.' });
                continue;
            }
            const repairAgent = { ...agent, prompt: `${agent.prompt}\n\n${TRACKER_REPAIR_INSTRUCTION}`,
                postProcess: { ...agent.postProcess, promptTransformMode: 'append' } };
            const run = await modelRun(context, options, repairAgent, text, `${options.namespace}:repair:${agent.id}`);
            const beforeText = text;
            const repaired = inspectTrackerRepairState(agent, run.outputText, displayOptions);
            if (run.status === 'done' && repaired.status === 'valid' && repaired.payloads.length >= inspection.blocks.length) {
                const merged = mergeTrackerRepairPayload(agent, text, run.outputText, { prepend: prepend(agent, run.outputText) });
                if (!merged.reason) text = merged.text;
            }
            runs.push({ ...run, ...(text === beforeText && run.status === 'done' ? { status: 'error', error: 'Tracker repair returned invalid output.' } : {}),
                mode: 'tracker-repair', beforeText, afterText: text, changed: text !== beforeText });
        }
    }
    if (!companionOutput && generationType !== 'impersonate' && (!manual || options.repairTrackers)) {
        for (const agent of utilities) {
            if (agent.postProcess.type === 'append') text += options.repairTrackers
                ? evaluate(aliases(environment, agent, text, generationType, options.assistantName, agentContextMacros(snapshot, options.mewmory, options.agentReference)), agent.postProcess.appendText, snapshot) : agent.postProcess.appendText;
        }
    }
    for (const agent of agents.filter(agent => manual || inline(agent))) {
        const activity = beginDiagnosticAgent(context, { id: agent.id, sourceTemplateId: agent.sourceTemplateId, phase: 'regex' });
        let outcome = 'done';
        try {
            aliases(environment, agent, text, generationType, options.assistantName, agentContextMacros(snapshot, options.mewmory, options.agentReference));
            const regexOptions = { isMarkdown: false, isPrompt: false,
                substituteParamsFn: (input, extra = {}) => environment.evaluate(input, { legacy: !snapshot.experimentalMacroEngine,
                    strictCapabilities: true, postProcess: extra.postProcessFn }),
                substituteParamsExtendedFn: (input, _extra, postProcess) => environment.evaluate(input, { legacy: !snapshot.experimentalMacroEngine,
                    strictCapabilities: true, postProcess }) };
            if (companionOutput || options.includeDisplayRegex) text = applyRegexScriptList(text, agent.regexScripts, 2, { ...regexOptions, isMarkdown: true });
            text = applyRegexScriptList(text, agent.regexScripts, 2, regexOptions);
        } catch (error) { outcome = 'error'; throw error; } finally { endDiagnosticAgent(activity, outcome); }
    }
    if (companionOutput) return savePhase(context, snapshot.account, phaseName, { identity, text, extra: {}, metadata: {}, runs });
    const { metadata, extra } = buildPostMetadataAndExtra();
    return savePhase(context, snapshot.account, phaseName, { identity, baseline, text, extra, metadata, runs });
}
