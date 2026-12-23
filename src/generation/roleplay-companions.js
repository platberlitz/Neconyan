import { projectPromptMediaRecords } from '../../public/scripts/prompt-media-policy.js';
import path from 'node:path';
import { readArtifact, writeArtifact, createProviderScope } from '../jobs/artifacts.js';
import { roleplayError, roleplayHash, withRoleplayAccount } from '../roleplay-store.js';
import { readRoleplaySettingsJson } from './settings-cache.js';
import { isSettingsFileTooLarge, settingsTooLargeError } from '../settings-read-limit.js';
import { getCounter } from '../mewmory/tokens.js';
import { captureRoleplayWorldInfoForAgentScan, prepareRoleplayWorldInfo } from './world-info.js';
import { activeRoleplayAuthorNote } from './roleplay-prompt.js';
import { resolveActiveAuthorsNote } from '../../public/scripts/authors-note-profiles.js';
import { readRoleplayAgents } from './roleplay-agents-source.js';
import { isNativeCompanion } from './agent-definition.js';
import { runAgentModelStep } from './agent-model-step.js';
import { groupByRequest } from '../../public/scripts/extensions/in-chat-agents/single-prompt.js';
import { roleplayPresetPrompts, runRoleplayAgentPostprocessing, scannedAgentLoreText } from './roleplay-agent-processing.js';
import { ACTIVE_LORE_MACRO, PRESET_PROMPTS_MACRO, usesAgentMacro } from '../../public/scripts/extensions/in-chat-agents/agent-context-macros.js';
import { companionEnvironment, companionMessageTokens, previousCompanionNoteRecords, previousCompanionNotes, recentCompanionContext, resolveCompanionText, singleCompanionPrompt, batchCompanionPrompt } from './companion-context.js';
import { describeCompanionGroupHearing } from '../../public/scripts/extensions/in-chat-agents/group-agent-policy.js';
import { readGroupSceneRules } from '../../public/scripts/group-chat-visibility.js';
import { COMPANION_FAILURE_MESSAGES, classifyCompanionFailureMessage, getActiveCompanionResults, isDiceRollerAgent, isEmptyOutputSentinel, MEMORY_SHARD_TEMPLATE_ID, resolveCompanionChatHistoryInjection } from '../../public/scripts/extensions/in-chat-agents/companion/companion-shared.js';
import { isLikelyCompanionNoteRefusal } from '../../public/scripts/extensions/in-chat-agents/prompt-transform-refusal.js';
import { getCompanionTrackerAutoRepairPayload, inspectCompanionTrackerOutput, normalizeCompanionTrackerRepairPayload } from '../../public/scripts/extensions/in-chat-agents/tracker-state.js';
import { captureCompanionCapacity, MAX_COMPANION_RESULT_BYTES } from './companion-capacity.js';
import { isRoleplayAgentStop, roleplayAgentsStopped } from './roleplay-agent-stop.js';
import { isRoleplayCompanionStop, openRoleplayCompanionStops } from './roleplay-companion-stop.js';
import { roleplayFollowRecords, roleplayFollowValue } from './roleplay-chat-follow.js';
import { uiText } from '../../public/scripts/ui-text.js';

const clean = value => String(value ?? '').replace(/\r\n?/g, '\n').trim();
const content = value => clean(value).replace(/^```[^\n]*\n([\s\S]*?)\n?```$/, '$1').trim().slice(0, 65536);
const fail = message => roleplayError('ROLEPLAY_COMPANION_INVALID', message, 409);
const references = agent => [...new Set([agent.id, agent.sourceTemplateId].filter(Boolean))];

function saved(context, account, key, identity) {
    return withRoleplayAccount({ owner: context.owner, directories: context.directories }, account, () => {
        const value = readArtifact(context.directories, context.job.id, key);
        if (value === undefined) return null;
        if (!value || typeof value !== 'object') throw fail('The saved companion stage is invalid.');
        const { hash, ...data } = value;
        if (data.identity !== identity || hash !== roleplayHash(data)) throw fail('The saved companion stage differs from its accepted input.');
        return value;
    });
}

function persist(context, account, key, data) {
    const value = { ...data, hash: roleplayHash(data) };
    const limit = key === 'roleplay-companions' ? MAX_COMPANION_RESULT_BYTES : 2 * 1024 * 1024;
    if (Buffer.byteLength(JSON.stringify(value)) > limit) throw fail('The saved companion stage is too large.');
    withRoleplayAccount({ owner: context.owner, directories: context.directories }, account, () => {
        const previous = readArtifact(context.directories, context.job.id, key);
        if (previous !== undefined && roleplayHash(previous) !== roleplayHash(value)) throw fail('The saved companion stage cannot be replaced.');
        if (previous === undefined) writeArtifact(context.directories, context.job.id, key, value);
    });
    return value;
}

/** The prospective host stays private until the reply and every companion effect can be committed. */
export function companionHostRecords(records, value, effect, assistantName) {
    const result = structuredClone(records);
    if (effect === 'continue') {
        result.at(-1).mes = value;
        result.at(-1).name = assistantName;
    } else {
        result.push({ is_user: false, is_system: false, name: assistantName, mes: value, extra: {} });
    }
    return result;
}

function referenceMap(agents) {
    const result = new Map();
    for (const agent of agents) for (const id of references(agent)) if (!result.has(id)) result.set(id, agent);
    return result;
}

function dependencies(agent, index) {
    return [...new Map(agent.companion.dependencies.map(id => index.get(id)).filter(Boolean).map(value => [value.id, value])).values()];
}

function linkedContext(options, agent, sources, index, completed) {
    const entries = new Map();
    for (const source of dependencies(agent, index)) entries.set(source.id, { source, dependency: true });
    for (const source of sources) {
        if (!source.companion.sendContextToCompanions || source.id === agent.id) continue;
        if (source.companion.contextRecipientAgentIds.some(id => references(agent).includes(id))) {
            entries.set(source.id, { source, dependency: entries.get(source.id)?.dependency ?? false });
        }
    }
    return [...entries.values()].flatMap(({ source, dependency }) => {
        const current = completed.get(source.id);
        const prior = current?.success ? current.record : previousCompanionNotes(options, source, { depth: 1, before: options.messages.length })[0]?.note;
        if (prior?.status !== 'done' || !clean(prior.content) || isEmptyOutputSentinel(prior.content)) return [];
        const text = current?.success ? resolveCompanionText(options, source, prior.content) : previousCompanionNotes(options, source, { depth: 1, before: options.messages.length })[0]?.content;
        return text ? [{ title: `${dependency && current?.success ? 'Completed companion' : 'Companion context'}: ${source.name}`, content: text }] : [];
    });
}

function units(agents, linked, binding, single) {
    const compatible = agent => roleplayHash({ binding: agent.binding ?? binding, model: agent.binding ? agent.modelOverride : '',
        ...(agent.fallbacks?.length ? { fallbacks: agent.fallbacks.map(fallback => fallback.binding) } : {}),
        context: Object.fromEntries(['contextMessages', 'skipUserMessages', 'minContextTokens', 'includeCharacterCard', 'includePersona', 'includeWorldInfo',
            'includeAuthorsNote', 'includeSystemPrompt', ...(single ? [] : ['includeHistory', 'historyDepth'])].map(key => [key, agent.companion[key]])), linked: linked.get(agent.id) ?? [] });
    if (single) return groupByRequest(agents, compatible);
    const ids = referenceMap(agents), edges = new Map(agents.map(agent => [agent.id, new Set()]));
    for (const agent of agents.filter(item => item.companion.batch)) {
        for (const id of agent.companion.batchAgentIds) {
            const other = ids.get(id);
            if (!other || other.id === agent.id || compatible(other) !== compatible(agent)) continue;
            edges.get(agent.id).add(other.id); edges.get(other.id).add(agent.id);
        }
    }
    const visited = new Set(), batches = [], singles = [];
    for (const agent of agents) {
        if (visited.has(agent.id)) continue;
        const queue = [agent.id], selected = new Set();
        while (queue.length) {
            const id = queue.shift();
            if (selected.has(id)) continue;
            selected.add(id); visited.add(id); queue.push(...edges.get(id));
        }
        const group = agents.filter(item => selected.has(item.id));
        (group.length > 1 ? batches : singles).push(group);
    }
    return [...batches, ...singles];
}

function parseBatch(text) {
    const result = new Map();
    const pattern = /<<<companion:([^>\r\n]+)>>>\s*([\s\S]*?)\s*<<<end:\1>>>/gi;
    for (const match of text.matchAll(pattern)) result.set(match[1].trim(), content(match[2]));
    return result;
}

async function worldInfoContext(context, options, agents, identity) {
    if (!agents.some(agent => agent.companion.includeWorldInfo)) return '';
    const key = 'roleplay-companion-world-info';
    const previous = saved(context, options.snapshot.account, key, identity);
    if (previous) return previous.text;
    // The capture is synchronous and immediately followed by preparation, so
    // preparation may skip its own opening capture. Its closing check still
    // refuses a book or settings edit that lands during the asynchronous scan.
    const snapshot = captureRoleplayWorldInfoForAgentScan(options.base, options.snapshot);
    const pre = readArtifact(context.directories, context.job.id, 'roleplay-agents-pre');
    const selection = await prepareRoleplayWorldInfo(options.base, snapshot, { capturedNow: true, macros: options.macros,
        promptChat: options.messages.filter(message => !message.is_system).map(message => String(message.mes ?? '')).reverse(),
        promptInjections: (pre?.extensions ?? []).filter(extension => extension.scan).map(extension => extension.content) });
    await options.assertCurrent?.();
    return persist(context, snapshot.account, key, { identity, text: [selection.worldInfoBefore, selection.worldInfoAfter].filter(Boolean).join('\n'),
        selectionHash: roleplayHash(selection) }).text;
}

function baseRecord(agent, model) {
    return { agentName: agent.name, agentCategory: agent.category, icon: agent.icon, profileId: model?.profileId ?? '', profileLabel: model?.fallbackLabel || agent.profileLabel || 'Main model',
        modelLabel: model?.model ?? agent.modelOverride, format: agent.companion.format, displayMode: agent.companion.displayMode,
        includeInChatHistory: agent.companion.includeInChatHistory, chatHistoryDepth: agent.companion.chatHistoryDepth,
        includeAllChatHistory: agent.companion.includeAllChatHistory, keepInChatHistoryWhenHostHidden: agent.companion.keepInChatHistoryWhenHostHidden,
        chatHistoryPlacement: agent.companion.chatHistoryPlacement, chatHistoryInjection: resolveCompanionChatHistoryInjection(agent.injection, agent.companion) };
}

/**
 * The single Companion start rule shared by the early display prediction and
 * the real run. It only decides which saved Companions are eligible and what
 * the pending cards look like; it never starts, saves or spends anything.
 */
export function planRoleplayCompanionStart({ agents, snapshot, pre, records, value, effect, assistantName, selectedAgentIds }) {
    const hidden = new Set(snapshot.agents.hiddenIds ?? []);
    // The Dice Roller is local: its directive is injected, but it never needs a
    // model step or a pending result card.
    const sources = agents.filter(agent => isNativeCompanion(agent) && !isDiceRollerAgent(agent) && agent.prompt.trim() && (selectedAgentIds || !hidden.has(agent.id)));
    const preparedRecords = companionHostRecords(projectPromptMediaRecords(records, snapshot.mediaPolicy, { hash: roleplayHash }), value, effect, assistantName);
    const messages = preparedRecords.slice(1);
    const hostResults = getActiveCompanionResults(messages.at(-1));
    const tokensFrom = start => messages.slice(start).filter(message => !message.is_system).reduce((total, message) => total + companionMessageTokens(message), 0);
    const availableTokens = tokensFrom(0);
    // Same rule as the browser: a finished Memory Shard summary is not rewritten
    // on every reply. The chat has to grow by the threshold again first.
    const grownSinceSummary = agent => {
        if (!agent.companion.minContextTokens || !references(agent).includes(MEMORY_SHARD_TEMPLATE_ID)) return true;
        for (let index = messages.length - 2; index >= 0; index--) {
            const result = getActiveCompanionResults(messages[index])[agent.id];
            const content = clean(result?.content);
            if (result?.status === 'done' && content && !isEmptyOutputSentinel(content)) return tokensFrom(index) >= agent.companion.minContextTokens;
        }
        return true;
    };
    const pending = selectedAgentIds ? sources.filter(agent => selectedAgentIds.some(id => references(agent).includes(id)))
        : sources.filter(agent => pre.activeIds.includes(agent.id) && agent.companion.trigger === 'auto'
            && availableTokens >= agent.companion.minContextTokens && grownSinceSummary(agent));
    return { sources, preparedRecords, messages, hostResults, pending };
}

/** Display-only pending cards, merged over notes already kept on this reply. */
export function roleplayCompanionPlaceholders({ hostResults, pending }) {
    const entries = new Map(Object.entries(hostResults));
    for (const agent of pending) entries.set(agent.id, { ...baseRecord(agent, null), status: 'pending', content: '' });
    return Object.fromEntries(entries);
}

/** Saved Companions are durable results, never a pending card, whatever their order. */
export function pendingRoleplayCompanionCards(pending, isSaved = () => false) {
    return pending.filter(agent => !isSaved(agent));
}

/** Run automatic or explicitly selected companions from saved inputs and acknowledged provider steps. */
export async function runRoleplayCompanions(context, options) {
    const { base, snapshot, records, value, generationType, effect, assistantName, binding, generate, assertCurrent } = options;
    // Display-only copies cannot change the saved result or interrupt paid work.
    const notifyProgress = results => {
        try { options.onProgress?.(structuredClone(results)); } catch { /* An observer does not own the job. */ }
    };
    const key = 'roleplay-companions';
    // Dialogue Colors markup is left out, so a recolour while companions run resumes the same stage. A job saved
    // before that keeps the identity it was saved with.
    const selection = options.selectedAgentIds ? { selectedAgentIds: options.selectedAgentIds, repair: Boolean(options.repair) } : {};
    const legacyIdentity = roleplayHash({ intent: context.job.intent, records, value, generationType, effect, ...selection });
    const savedIdentities = withRoleplayAccount({ owner: context.owner, directories: context.directories }, snapshot.account,
        () => [key, 'roleplay-companion-world-info'].map(name => readArtifact(context.directories, context.job.id, name)?.identity));
    const identity = savedIdentities.includes(legacyIdentity) ? legacyIdentity
        : roleplayHash({ intent: context.job.intent, records: roleplayFollowRecords(records), value, generationType, effect, ...selection });
    const follow = identity === legacyIdentity ? input => input : roleplayFollowValue;
    const previous = saved(context, snapshot.account, key, identity);
    if (previous) { notifyProgress(previous.results); return previous; }
    const all = readRoleplayAgents(base, snapshot, options.agentCache);
    const pre = readArtifact(context.directories, context.job.id, 'roleplay-agents-pre');
    if (!pre || pre.intentHash !== roleplayHash(context.job.intent) || pre.policyHash !== roleplayHash(snapshot.agents)) throw fail('The companion activation input needs recovery.');
    const { hash: preHash, ...preData } = pre;
    if (preHash !== roleplayHash(preData)) throw fail('The companion activation input is damaged.');
    // Admission measures the whole saved chat, even if a swipe omits its old reply from the prompt.
    const capacity = captureCompanionCapacity(all, options.metadataRecords ?? records, snapshot.source, { agentContext: Boolean(snapshot.agentContext),
        trigger: snapshot.global?.trigger, hiddenIds: snapshot.agents.hiddenIds });
    if (roleplayHash(capacity) !== roleplayHash(snapshot.companionCapacity ?? null)) {
        throw fail('The admitted Companion result capacity differs from its saved source.');
    }
    const plan = planRoleplayCompanionStart({ agents: all, snapshot, pre, records, value, effect, assistantName, selectedAgentIds: options.selectedAgentIds });
    const { sources, preparedRecords, messages, hostResults } = plan;
    let pending = plan.pending;
    const index = referenceMap(sources);
    if (options.selectedAgentIds?.length && !pending.length) throw fail('The selected companion is not enabled in this saved context.');
    const input = { ...options, records: preparedRecords, messages, agents: all };
    // Who in the group heard everything a note read, so it only reaches their prompts.
    const groupHearing = agent => snapshot.groupMembers ? describeCompanionGroupHearing({
        members: snapshot.groupMembers.map(member => member.avatar), source: messages.at(-1),
        read: recentCompanionContext(input, agent).coverage.map(entry => messages[entry.index]).filter(Boolean),
        notes: agent.companion.includeHistory ? previousCompanionNoteRecords(input, agent).map(entry => entry.note) : [],
        rules: readGroupSceneRules(preparedRecords[0]?.chat_metadata, messages) }) : null;
    const settings = withRoleplayAccount(base, snapshot.account, () => {
        let value;
        try {
            value = readRoleplaySettingsJson(path.join(base.directories.root, 'settings.json'));
        } catch (error) {
            // An oversized settings file is named as such; damage keeps its recovery error.
            if (isSettingsFileTooLarge(error)) throw settingsTooLargeError();
            throw error;
        }
        if (!value) throw fail('The saved companion settings are unreadable.');
        return value;
    });
    input.systemPrompt = String(settings.power_user?.sysprompt?.content ?? '');
    input.authorsNote = snapshot.authorNote
        ? activeRoleplayAuthorNote(snapshot.authorNote)
        : resolveActiveAuthorsNote({
            chatMetadata: records[0]?.chat_metadata,
            noteSettings: settings.extension_settings?.note,
            groupId: snapshot.source?.groupId ?? '',
            characterAvatar: snapshot.source?.locator?.avatar ?? '',
            personaAvatar: settings.user_avatar ?? '',
            userMessages: messages.filter(message => message?.is_user).length,
        });
    // World Info and the tokenizer are only paid for by a Companion that asks
    // for them. A Companion without World Info can leave before that scan starts.
    let worldInfoPromise = null;
    const worldInfoText = () => (worldInfoPromise ??= worldInfoContext(context, input, sources, identity));
    // {{active-lore}} and {{preset-prompts}} likewise scan or read only for a Companion prompt that uses them.
    let referencePromise = null;
    const agentReference = () => (referencePromise ??= (async () => {
        const uses = name => sources.some(agent => usesAgentMacro(agent.prompt, name));
        input.agentReference = {
            lore: uses(ACTIVE_LORE_MACRO) ? options.activeLore ?? await scannedAgentLoreText(context, { ...input, namespace: 'companions' }, sources, identity) : '',
            presetPrompts: uses(PRESET_PROMPTS_MACRO) ? options.presetPrompts ?? await roleplayPresetPrompts(context.directories, binding, generationType, options.resolvePresetProfile) : null,
        };
    })());
    let counterPromise = null;
    const count = async value => (await (counterPromise ??= getCounter(snapshot.tokenizer))).count(value);
    const completed = new Map(), visited = new Set(pending.map(agent => agent.id)), changed = new Set();
    const durableCompanions = new Set();
    const isDurableCompanion = agent => {
        if (durableCompanions.has(agent.id)) return true;
        try {
            const savedResult = readArtifact(context.directories, context.job.id, `roleplay-companion:${agent.id}`);
            if (savedResult !== undefined) durableCompanions.add(agent.id);
            return savedResult !== undefined;
        } catch { return false; }
    };
    const shared = { ...context, providerScope: context.providerScope ?? createProviderScope(context) };
    const isRepairTarget = agent => Boolean(options.repair && (!options.selectedAgentIds || options.selectedAgentIds.some(id => references(agent).includes(id))));
    const publishProgress = () => {
        if (roleplayAgentsStopped(context)) return;
        const cards = pendingRoleplayCompanionCards(pending, isDurableCompanion);
        const entries = new Map(Object.entries(roleplayCompanionPlaceholders({ hostResults, pending: cards })));
        for (const [id, result] of completed) entries.set(id, result.record);
        notifyProgress(Object.fromEntries(entries));
    };
    // Show pending work before the World Info scan, token counting or provider
    // preparation can delay it. The same cards are replaced by real results.
    // A stopped pass has nothing writing, so it skips the cards and clears them
    // through the final notification.
    if (!roleplayAgentsStopped(context)) publishProgress();

    const remember = result => {
        completed.set(result.agentId, result);
        if (result.changed) changed.add(result.agentId);
        publishProgress();
        return result;
    };

    const storeResult = (agent, runIdentity, record, success) => {
        const prior = Object.hasOwn(hostResults, agent.id) ? hostResults[agent.id] : null;
        return remember(persist(context, snapshot.account, `roleplay-companion:${agent.id}`, { identity: runIdentity, agentId: agent.id, record, success,
            changed: success && clean(prior?.content) !== clean(record.content) }));
    };
    const failedResult = (agent, runIdentity, reason, model = null) => {
        const cached = saved(context, snapshot.account, `roleplay-companion:${agent.id}`, runIdentity);
        if (cached) return remember(cached);
        const prior = Object.hasOwn(hostResults, agent.id) ? hostResults[agent.id] : null;
        const failureKind = classifyCompanionFailureMessage(reason) || 'other';
        const record = prior?.status === 'done' ? { ...prior, lastRunError: reason, lastRunFailureKind: failureKind }
            : { ...baseRecord(agent, model), status: 'error', content: '', error: reason, failureKind, tokenUsage: null, updatedAt: Date.now() };
        return storeResult(agent, runIdentity, record, false);
    };
    // A Companion the user stopped keeps its earlier note, as a browser Stop does.
    const cancelledResult = (agent, runIdentity) => {
        const cached = saved(context, snapshot.account, `roleplay-companion:${agent.id}`, runIdentity);
        if (cached) return remember(cached);
        const prior = Object.hasOwn(hostResults, agent.id) ? hostResults[agent.id] : null;
        const reason = COMPANION_FAILURE_MESSAGES.cancelled;
        const record = prior?.status === 'done' ? { ...prior, lastRunError: reason, lastRunFailureKind: 'cancelled' }
            : { ...baseRecord(agent, null), status: 'cancelled', content: '', error: reason, failureKind: 'cancelled', tokenUsage: null, updatedAt: Date.now() };
        return storeResult(agent, runIdentity, record, false);
    };
    let stops = null;
    // Runs work that ends early once every listed Companion is stopped.
    const stoppable = async (agentIds, run) => {
        const watch = stops.watch(agentIds);
        try {
            return await run({ ...shared, signal: AbortSignal.any([shared.signal, watch.signal]) });
        } catch (error) {
            if (watch.signal.aborted && !shared.signal.aborted) throw watch.signal.reason;
            throw error;
        } finally { watch.release(); }
    };
    const withStopResult = async (agent, runIdentity, run) => {
        try { return await run(); } catch (error) {
            if (!isRoleplayCompanionStop(error)) throw error;
            return cancelledResult(agent, runIdentity);
        }
    };
    const withRefusalResult = async (agent, runIdentity, run) => {
        try { return await run(); } catch (error) {
            // Provider-level refusals belong on this note, just like a refusal in its text.
            // Other failures still use the workflow's recovery and source-safety checks.
            if (error?.code !== 'GENERATION_BLOCKED') throw error;
            return failedResult(agent, runIdentity, COMPANION_FAILURE_MESSAGES.refusal);
        }
    };
    const usageOf = async (prompt, raw) => ({ inputTokens: await count(JSON.stringify(prompt.messages)),
        outputTokens: await count(JSON.stringify({ role: 'assistant', content: content(raw) })) });
    // A refusal is a failed run, not a Companion note. The setting that discards refusals
    // from other Agents also applies here, so turning it off restores the old behaviour.
    const isCompanionRefusal = text => snapshot.agents?.refusalGuard !== false && isLikelyCompanionNoteRefusal(content(text));
    const trackerDisplayOptions = agent => {
        // Display validation may override the speaker, but must not mutate the accepted request.
        const environment = companionEnvironment({ ...input, macros: { ...input.macros, names: { ...input.macros.names } } }, agent);
        const evaluate = (text, postProcess) => environment.evaluate(text, { legacy: !snapshot.experimentalMacroEngine, strictCapabilities: true, postProcess });
        return { characterOverride: assistantName,
            substituteParamsFn: (text, extra = {}) => evaluate(text, extra.postProcessFn),
            substituteParamsExtendedFn: (text, _extra, postProcess) => evaluate(text, postProcess) };
    };
    // Automatic tracker runs keep only the tracker block: story prose is regenerated once, a broken block gets one repair pass.
    const cleanTrackerOutput = async (agent, text, sections, stepName, ctx = shared) => {
        const usage = [];
        let model = null;
        const ask = async (repair, extra, suffix) => {
            const prompt = singleCompanionPrompt({ ...input, repair }, agent, extra);
            model = await runModel(agent, `${stepName}:${suffix}`, prompt, agent.companion.maxTokens, [agent], text => repair
                ? !!getCompanionTrackerAutoRepairPayload(agent, content(text), { ...displayOptions, previousText: broken })
                : inspectCompanionTrackerOutput(agent, content(text), displayOptions).action === 'keep', ctx);
            usage.push(await usageOf(prompt, model.text));
            return model.lengthLimited ? null : content(model.text);
        };
        const done = value => ({ text: value, model, usage });
        const failed = reason => ({ error: reason, model, usage });
        const displayOptions = trackerDisplayOptions(agent);
        let check = inspectCompanionTrackerOutput(agent, text, displayOptions);
        if (check.action === 'keep') return done(check.content);
        let broken = text;
        if (check.action === 'regenerate') {
            const fallback = check.content;
            const next = await ask(false, sections, 'tracker-regenerate');
            if (next === null) return failed(uiText('The reply reached its output limit.'));
            check = inspectCompanionTrackerOutput(agent, next, displayOptions);
            if (check.action === 'keep') return done(check.content);
            if (check.content || fallback) return done(check.content || fallback);
            broken = next;
        }
        const repaired = await ask(true, [...sections, { title: 'Current companion agent note', content: broken }], 'tracker-repair');
        if (repaired === null) return failed('The reply reached its output limit.');
        const payload = getCompanionTrackerAutoRepairPayload(agent, repaired, { ...displayOptions, previousText: broken });
        return payload ? done(payload) : failed('Tracker repair returned invalid output.');
    };
    const finishResult = async (agent, raw, model, prompt, runIdentity, tokenUsage, coverage, sections = [], stepName = `companion:${agent.id}`, ctx = shared) => {
        const cached = saved(context, snapshot.account, `roleplay-companion:${agent.id}`, runIdentity);
        if (cached) return remember(cached);
        if (model.lengthLimited) return failedResult(agent, runIdentity, 'The reply reached its output limit.', model);
        let text = content(raw);
        if (!text) return failedResult(agent, runIdentity, 'Companion returned no output.', model);
        if (isCompanionRefusal(text)) return failedResult(agent, runIdentity, COMPANION_FAILURE_MESSAGES.refusal, model);
        let usage = tokenUsage ?? await usageOf(prompt, raw);
        if (!isRepairTarget(agent) && agent.category === 'tracker') {
            const cleaned = await cleanTrackerOutput(agent, text, sections, stepName, ctx);
            usage = cleaned.usage.reduce((total, next) => ({ inputTokens: total.inputTokens + next.inputTokens,
                outputTokens: total.outputTokens + next.outputTokens }), usage);
            if (cleaned.error) return failedResult(agent, runIdentity, cleaned.error, cleaned.model ?? model);
            text = cleaned.text;
            model = cleaned.model ?? model;
        }
        const post = await runRoleplayAgentPostprocessing(ctx, { ...options, companionAgent: agent, generationType: 'companion_output',
            namespace: `companion:${agent.id}`, value: text, records: preparedRecords,
            metadataRecords: companionHostRecords(records, value, effect, assistantName), assertCurrent, generate });
        text = content(post.text);
        if (isRepairTarget(agent) && agent.category === 'tracker') {
            text = normalizeCompanionTrackerRepairPayload(agent, text, {
                ...trackerDisplayOptions(agent), previousText: hostResults[agent.id]?.content,
            }).payload;
            if (!text) return failedResult(agent, runIdentity, 'Tracker repair returned invalid output.', model);
        } else if (!text) return failedResult(agent, runIdentity, 'Companion returned no output.', model);
        const prior = Object.hasOwn(hostResults, agent.id) ? hostResults[agent.id] : {};
        const record = { ...prior, ...baseRecord(agent, model), status: 'done', content: text, error: '', tokenUsage: usage, updatedAt: model.completedAt };
        delete record.lastRunError; delete record.lastRunFailureKind; delete record.failureKind; delete record.previousResult;
        if (references(agent).includes(MEMORY_SHARD_TEMPLATE_ID) && coverage) record.contextCoverage = coverage;
        const heard = groupHearing(agent);
        if (heard) record.groupHeard = heard;
        else delete record.groupHeard;
        return storeResult(agent, runIdentity, record, true);
    };
    const runModel = (agent, name, prompt, maxTokens, diagnosticAgents = [agent], acceptOutput, ctx = shared) => runAgentModelStep(ctx, { base, account: snapshot.account, name, companion: true,
        diagnostic: diagnosticAgents.map(item => ({ id: item.id, sourceTemplateId: item.sourceTemplateId, phase: 'companions' })),
        identity: roleplayHash({ identity, agents: name, messages: follow(prompt.messages) }), binding: agent.binding ?? binding,
        modelOverride: agent.binding ? agent.modelOverride : '', fallbacks: agent.fallbacks, maxTokens, macros: options.macros, tokenizer: snapshot.tokenizer,
        fallbackContext: snapshot.maxContext, assertCurrent, generate, acceptOutput, fallbackOnRefusal: true, isEmptyOutput: text => !content(text), buildMessages: () => prompt.messages });
    const runSingle = async (agent, sections, suffix = '') => {
        const runIdentity = roleplayHash({ identity, agent: agent.id, sections: follow(sections), suffix });
        const cached = saved(context, snapshot.account, `roleplay-companion:${agent.id}`, runIdentity);
        if (cached) return remember(cached);
        if (stops.isStopped(agent.id)) return cancelledResult(agent, runIdentity);
        const prior = Object.hasOwn(hostResults, agent.id) ? hostResults[agent.id] : null;
        if (isRepairTarget(agent) && agent.category === 'tracker' && prior?.content) {
            const normalised = normalizeCompanionTrackerRepairPayload(agent, prior.content, trackerDisplayOptions(agent)).payload;
            if (normalised) {
                const record = { ...prior, ...baseRecord(agent, null), status: 'done', content: normalised, error: '', updatedAt: Date.now() };
                delete record.lastRunError; delete record.lastRunFailureKind; delete record.failureKind; delete record.previousResult;
                return storeResult(agent, runIdentity, record, true);
            }
        }
        const extra = isRepairTarget(agent) && prior?.content ? [...sections, { title: 'Current companion agent note', content: prior.content }] : sections;
        if (agent.companion.includeWorldInfo) input.worldInfo = await worldInfoText();
        await agentReference();
        const prompt = singleCompanionPrompt({ ...input, repair: isRepairTarget(agent) }, agent, extra);
        const stepName = `companion:${agent.id}${suffix}`;
        const acceptOutput = text => {
            const value = content(text);
            if (isCompanionRefusal(value)) return false;
            if (agent.category !== 'tracker') return true;
            return isRepairTarget(agent)
                ? !!normalizeCompanionTrackerRepairPayload(agent, value, { ...trackerDisplayOptions(agent), previousText: prior?.content }).payload
                : inspectCompanionTrackerOutput(agent, value, trackerDisplayOptions(agent)).action === 'keep';
        };
        return withStopResult(agent, runIdentity, () => withRefusalResult(agent, runIdentity, () => stoppable([agent.id], async ctx => {
            const model = await runModel(agent, stepName, prompt, agent.companion.maxTokens, [agent], acceptOutput, ctx);
            return finishResult(agent, model.text, model, prompt, runIdentity, null, prompt.coverage, sections, stepName, ctx);
        })));
    };
    const runUnit = async (group, sections) => {
        if (group.length === 1 || group.some(isRepairTarget)) {
            const outputs = [];
            for (const agent of group) outputs.push(await runSingle(agent, sections.get(agent.id)));
            return outputs;
        }
        if (group[0].companion.includeWorldInfo) input.worldInfo = await worldInfoText();
        await agentReference();
        const linked = sections.get(group[0].id), prompt = batchCompanionPrompt(input, group, linked);
        const name = `companion-batch:${roleplayHash(group.map(agent => agent.id))}`;
        const batchIdentity = agent => roleplayHash({ identity, agent: agent.id, batch: name, sections: follow(sections.get(agent.id)) });
        const stoppedMember = agent => {
            const cached = saved(context, snapshot.account, `roleplay-companion:${agent.id}`, batchIdentity(agent));
            return cached ? remember(cached) : stops.isStopped(agent.id) ? cancelledResult(agent, batchIdentity(agent)) : null;
        };
        // The batch keeps its members so a resumed job asks the same request;
        // it is only skipped or cut short when every member was stopped.
        if (group.every(agent => stops.isStopped(agent.id))) return group.map(agent => stoppedMember(agent));
        let model;
        try {
            model = await stoppable(group.map(agent => agent.id), ctx => runModel(group[0], name, prompt,
                Math.min(64000, group.reduce((total, agent) => total + agent.companion.maxTokens, 0)), group, text => !isCompanionRefusal(text), ctx));
        } catch (error) {
            if (isRoleplayCompanionStop(error)) return group.map(agent => cancelledResult(agent, batchIdentity(agent)));
            if (error?.code !== 'GENERATION_BLOCKED') throw error;
            return group.map(agent => failedResult(agent, batchIdentity(agent), COMPANION_FAILURE_MESSAGES.refusal));
        }
        const parsed = parseBatch(model.text);
        // A member that refused inside an accepted batch tries again on its own, starting at the
        // first fallback the batch did not use, so its siblings keep their notes and no spent
        // connection is asked again.
        const unusedFallbacks = (group[0].fallbacks ?? []).slice(model.fallbackIndex ?? 0);
        const refusedMember = agent => unusedFallbacks.length > 0 && !model.lengthLimited && isCompanionRefusal(parsed.get(agent.id) ?? '');
        const retryRefusedMember = agent => runSingle({ ...agent, binding: unusedFallbacks[0].binding, modelOverride: '', fallbacks: unusedFallbacks.slice(1) },
            sections.get(agent.id), ':refused-batch-result');
        const taskCounts = await Promise.all(prompt.tasks.map(task => count([task.content, task.notes].filter(Boolean).join('\n\n'))));
        const total = await count(JSON.stringify(prompt.messages)), sharedTokens = Math.max(0, total - taskCounts.reduce((sum, value) => sum + value, 0)) / group.length;
        const outputs = [];
        for (let offset = 0; offset < group.length; offset++) {
            const agent = group[offset], runIdentity = batchIdentity(agent);
            const stoppedResult = stoppedMember(agent);
            if (stoppedResult) outputs.push(stoppedResult);
            else if (model.lengthLimited) outputs.push(failedResult(agent, runIdentity, 'The reply reached its output limit.', model));
            else if (!parsed.get(agent.id)) outputs.push(await runSingle(agent, sections.get(agent.id), ':missing-batch-result'));
            else if (refusedMember(agent)) outputs.push(await retryRefusedMember(agent));
            else outputs.push(await withStopResult(agent, runIdentity, () => withRefusalResult(agent, runIdentity, () => stoppable([agent.id], async ctx => finishResult(agent,
                parsed.get(agent.id), model, prompt, runIdentity, {
                    inputTokens: Math.round(taskCounts[offset] + sharedTokens), outputTokens: await count(JSON.stringify({ role: 'assistant', content: parsed.get(agent.id) })) },
                prompt.coverage, sections.get(agent.id), `${name}:${agent.id}`, ctx)))));
        }
        return outputs;
    };

    stops = openRoleplayCompanionStops(context.job.id, { isActive: id => visited.has(id) && !completed.has(id) });
    try {
        while (pending.length) {
            publishProgress();
            const remaining = new Set(pending.map(agent => agent.id));
            const blocked = pending.filter(agent => agent.companion.waitForDependencies && dependencies(agent, index).some(dependency => completed.has(dependency.id) && !completed.get(dependency.id).success));
            const ready = pending.filter(agent => !blocked.includes(agent) && (!agent.companion.waitForDependencies || dependencies(agent, index).every(dependency => !remaining.has(dependency.id))));
            const cyclic = ready.length || blocked.length ? [] : pending;
            for (const agent of [...blocked, ...cyclic]) {
                const runIdentity = roleplayHash({ identity, agent: agent.id, dependencyFailure: true });
                const result = saved(context, snapshot.account, `roleplay-companion:${agent.id}`, runIdentity)
                ?? failedResult(agent, runIdentity, cyclic.length ? 'Companion dependencies form a cycle.' : 'A required companion did not complete.');
                remember(result);
            }
            const sections = new Map(ready.map(agent => [agent.id, linkedContext(input, agent, sources, index, completed)]));
            const groups = units(ready, sections, binding, snapshot.agents.companionMode === 'single');
            const runRemaining = group => runUnit(group, sections).catch(error => {
                if (!isRoleplayAgentStop(error)) throw error;
                return [];
            });
            let results = [];
            if (['parallel', 'single'].includes(snapshot.agents.companionMode)) {
                const settled = await Promise.allSettled(groups.map(runRemaining));
                const failure = settled.find(item => item.status === 'rejected');
                if (failure) throw failure.reason;
                results = settled.flatMap(item => item.value);
            } else for (const group of groups) results.push(...await runRemaining(group));
            for (const result of results) {
                completed.set(result.agentId, result);
                if (result.changed) changed.add(result.agentId);
            }
            pending = pending.filter(agent => !completed.has(agent.id));
            if (roleplayAgentsStopped(context)) break;
            if (!pending.length) {
                pending = sources.filter(agent => !visited.has(agent.id) && dependencies(agent, index).some(dependency => changed.has(dependency.id)));
                for (const agent of pending) visited.add(agent.id);
            }
        }
    } finally { stops.close(); }
    const resultEntries = new Map(Object.entries(hostResults));
    for (const [id, result] of completed) resultEntries.set(id, result.record);
    const finalResults = Object.fromEntries(resultEntries);
    // Clear any still-pending card for a Companion that was stopped or skipped
    // before the result is persisted. Display only: the saved record is next.
    notifyProgress(finalResults);
    return persist(context, snapshot.account, key, { identity, results: finalResults,
        completed: [...completed.keys()], resultHashes: Object.fromEntries([...completed].map(([id, result]) => [id, result.hash])) });
}
