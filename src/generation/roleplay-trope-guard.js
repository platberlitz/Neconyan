import { readArtifact, writeArtifact } from '../jobs/artifacts.js';
import { roleplayError, roleplayHash, withRoleplayAccount } from '../roleplay-store.js';
import { createMacroEnvironment } from '../macros/index.js';
import { readRoleplayAgents } from './roleplay-agents-source.js';
import { isNativeCompanion } from './agent-definition.js';
import { runAgentModelStep } from './agent-model-step.js';
import { isRoleplayAgentStop } from './roleplay-agent-stop.js';
import { agentMessageExtra, agentTransformHistory } from './agent-message-state.js';
import { resolveSavedCompanionText } from './companion-feedback.js';
import { ROLEPLAY_TROPE_GUARD_KEY, roleplayTropeGuardIdentity } from './trope-guard-proof.js';
import {
    buildTropeGuardRewriteMessages,
    getTropeGuardBanList,
    getTropeGuardCaughtNames,
    isTropeGuardAgent,
    normalizeTropeGuardRewriteOutput,
    parseTropeGuardVerdict,
    shouldRunTropeGuardRewrite,
} from '../../public/scripts/extensions/in-chat-agents/companion/companion-shared.js';
import { isLikelyPromptTransformRefusal } from '../../public/scripts/extensions/in-chat-agents/prompt-transform-refusal.js';
import { uiText } from '../../public/scripts/ui-text.js';

const fail = message => roleplayError('ROLEPLAY_COMPANION_INVALID', message, 409);

function readSaved(context, account, identity) {
    return withRoleplayAccount({ owner: context.owner, directories: context.directories }, account, () => {
        const value = readArtifact(context.directories, context.job.id, ROLEPLAY_TROPE_GUARD_KEY);
        if (value === undefined) return null;
        const { hash, ...data } = value ?? {};
        if (data.identity !== identity || hash !== roleplayHash(data)) throw fail('The saved Trope Guard rewrite differs from its accepted input.');
        return value;
    });
}

function persist(context, account, data) {
    const value = { ...data, hash: roleplayHash(data) };
    withRoleplayAccount({ owner: context.owner, directories: context.directories }, account, () => {
        const previous = readArtifact(context.directories, context.job.id, ROLEPLAY_TROPE_GUARD_KEY);
        if (previous !== undefined && roleplayHash(previous) !== roleplayHash(value)) throw fail('The saved Trope Guard rewrite cannot be replaced.');
        if (previous === undefined) writeArtifact(context.directories, context.job.id, ROLEPLAY_TROPE_GUARD_KEY, value);
    });
    return value;
}

/**
 * Runs one rewrite pass when the Trope Guard note for this reply says a listed trope slipped in.
 * It runs after the post-reply Agents and every Companion have finished, so it never races them, and
 * it runs at most once per reply: the result is saved as a job artifact and replayed on resume.
 * A failed rewrite keeps the original text and records a plain-language reason on the note.
 * Returns null when no rewrite applies.
 */
export async function runRoleplayTropeGuardRewrite(context, options) {
    const { base, snapshot, records = [], binding, generate, assertCurrent, macros, agentCache, assistantName = '', effect, generationType, post, companions } = options;
    if (!post || !companions || effect === 'continue' || ['continue', 'impersonate', 'quiet'].includes(generationType)) return null;
    const results = companions.results ?? {};
    const hidden = new Set(snapshot.agents?.hiddenIds ?? []);
    const agent = readRoleplayAgents(base, snapshot, agentCache)
        .find(item => isNativeCompanion(item) && isTropeGuardAgent(item) && !hidden.has(item.id) && companions.completed?.includes(item.id));
    if (!agent) return null;
    const result = results[agent.id];
    if (!shouldRunTropeGuardRewrite(result, agent.settings)) return null;
    const original = String(post.text ?? '');
    if (!original.trim()) return null;
    const identity = roleplayTropeGuardIdentity(context.job.intent, post.hash, companions.hash);
    const previous = readSaved(context, snapshot.account, identity);
    if (previous) return previous;

    const source = snapshot.source;
    const environment = createMacroEnvironment(macros ?? {}, {}, { readOnly: true });
    const host = { is_user: false, is_system: false, name: assistantName, mes: original };
    const resolve = value => {
        try {
            return resolveSavedCompanionText(value, host, snapshot, environment);
        } catch {
            return String(value ?? '');
        }
    };
    const banList = getTropeGuardBanList(agent.settings, { avatar: source?.locator?.avatar, groupId: source?.groupId, chatId: source?.locator?.chat }, resolve);
    const { caught } = parseTropeGuardVerdict(result.content);
    const messages = buildTropeGuardRewriteMessages({ text: original, caught, banList, note: result.content, assistantName });
    const refusalGuard = snapshot.agents?.refusalGuard !== false;
    let text = original, failure = '';
    try {
        const model = await runAgentModelStep(context, { base, account: snapshot.account, name: `trope-guard-rewrite:${agent.id}`, companion: true,
            diagnostic: [{ id: agent.id, sourceTemplateId: agent.sourceTemplateId, phase: 'companions' }],
            identity: roleplayHash({ identity, messages }), binding: agent.binding ?? binding,
            modelOverride: agent.binding ? agent.modelOverride : '', fallbacks: agent.fallbacks, maxTokens: agent.companion?.maxTokens,
            macros, tokenizer: snapshot.tokenizer, fallbackContext: snapshot.maxContext, assertCurrent, generate,
            isEmptyOutput: output => !normalizeTropeGuardRewriteOutput(output), buildMessages: () => messages, fallbackOnRefusal: true,
            acceptOutput: output => !refusalGuard || !isLikelyPromptTransformRefusal(normalizeTropeGuardRewriteOutput(output), original) });
        const rewritten = normalizeTropeGuardRewriteOutput(model?.text);
        if (!model || !rewritten) failure = uiText('The rewrite came back empty.');
        else if (model.lengthLimited) failure = uiText('The rewrite was cut off by the token limit.');
        else if (refusalGuard && isLikelyPromptTransformRefusal(rewritten, original)) failure = uiText('The model declined to rewrite the reply.');
        else if (rewritten === original.trim()) failure = uiText('The rewrite came back unchanged.');
        else text = rewritten;
    } catch (error) {
        // A Stop or a cancelled job keeps its own error; any other failure keeps the original reply.
        if (isRoleplayAgentStop(error) || error?.name === 'AbortError' || context.signal?.aborted) throw error;
        failure = String(error?.message || 'The rewrite request failed.').slice(0, 500);
    }
    const marker = { status: failure ? 'failed' : 'rewritten', tropes: caught, names: getTropeGuardCaughtNames(caught, banList), ...(failure ? { error: failure } : {}), at: Date.now() };
    const nextResults = { ...results, [agent.id]: { ...result, tropeGuardRewrite: marker } };
    const extra = {};
    if (!failure) {
        const history = post.extra?.inChatAgentTransformHistory
            ?? agentTransformHistory(agentMessageExtra(records.at(-1), 'inChatAgentTransformHistory'), original);
        extra.inChatAgentTransformHistory = [...history, { agentId: agent.id, agentName: agent.name || 'Trope Guard', mode: 'combined',
            order: Number(agent.order) || 0, profileLabel: '', modelLabel: '', beforeText: original, afterText: text, timestamp: marker.at }].slice(-10);
        extra.inChatAgentTransformRedo = [];
    }
    return persist(context, snapshot.account, { identity, baseline: original, text, results: nextResults, extra });
}
