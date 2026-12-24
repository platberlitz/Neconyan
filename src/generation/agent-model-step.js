import { classifyGenerationOutcome, providerBlockedError } from '../../public/scripts/generation-outcome.js';
import { outputTokenRetryLimit } from '../../public/scripts/extensions/in-chat-agents/companion/companion-shared.js';
import { createMacroEnvironment } from '../macros/index.js';
import { getCounter } from '../mewmory/tokens.js';
import { readArtifact, unresolvedProviderStep, writeArtifact } from '../jobs/artifacts.js';
import { markProviderSettled } from '../jobs/store.js';
import { roleplayError, roleplayHash, withRoleplayAccount } from '../roleplay-store.js';
import { MAX_AGENT_FALLBACK_CONNECTIONS } from './agent-definition.js';
import { getChatProfileContextLimit, resolveGenerationProfile } from './profiles.js';
import { prepareHelperPartialPrefill, joinHelperPartialPrefill, stripPrefilledReasoning } from '../../public/scripts/extensions/helper-prefill.js';
import { markAssistantPrefill, assistantPrefillWasSkipped } from '../../public/scripts/assistant-prefill.js';
import { runChatProfile } from './service.js';
import { beginDiagnosticAgent, endDiagnosticAgent } from '../diagnostic-activity.js';
import { isRoleplayAgentStop, withRoleplayAgentStop } from './roleplay-agent-stop.js';
import { isRoleplayCompanionStop } from './roleplay-companion-stop.js';
import { uiText } from '../../public/scripts/ui-text.js';

const fail = message => roleplayError('ROLEPLAY_AGENT_RECOVERY', message, 503);
const limited = result => ['length', 'max_tokens', 'MAX_TOKENS', 'max_output_tokens'].includes(result.finishReason
    ?? result.response?.choices?.[0]?.finish_reason ?? result.response?.stop_reason ?? result.response?.candidates?.[0]?.finishReason);

const NO_FALLBACK_CODES = new Set(['GENERATION_BLOCKED', 'ROLEPLAY_AGENT_RECOVERY', 'PROVIDER_OUTCOME_UNKNOWN',
    'ROLEPLAY_SOURCE_CHANGED', 'ROLEPLAY_AGENT_SOURCE_CHANGED']);

function canTryFallback(context, error, options) {
    const refused = options.fallbackOnRefusal && error?.code === 'GENERATION_BLOCKED' && error.generationOutcome?.status === 'blocked';
    return !context.signal?.aborted && error?.name !== 'AbortError' && (refused || !NO_FALLBACK_CODES.has(error?.code));
}

/**
 * Runs the Agent's own connection, then each saved fallback connection in order when the
 * previous one fails, is cut off or returns unusable output. Every attempt is its own saved step, and a failed
 * attempt is recorded so a restart continues with the next connection instead of repeating it.
 * Fallbacks never reuse the Agent's model override, which belongs to its own connection.
 */
export async function runAgentModelStep(context, options) {
    if (options.partialPrefill) options = { ...options, identity: roleplayHash({ identity: options.identity, partialPrefill: options.partialPrefill }) };
    return withRoleplayAgentStop(context, scoped => runAgentModelWithFallbacks(scoped, options));
}

async function runAgentModelWithFallbacks(context, options) {
    const primaryId = options.binding?.profileId ?? '';
    const fallbacks = (Array.isArray(options.fallbacks) ? options.fallbacks : [])
        .filter(item => item?.binding && item.binding.profileId !== primaryId).slice(0, MAX_AGENT_FALLBACK_CONNECTIONS);
    if (!fallbacks.length) return runSingleAgentModelStep(context, options);
    const lock = callback => withRoleplayAccount(options.base, options.account, callback);
    const attempts = [{ binding: options.binding, modelOverride: options.modelOverride ?? '', name: options.name, profileLabel: '' },
        ...fallbacks.map((item, index) => ({ binding: item.binding, modelOverride: '', name: `${options.name}:fallback:${index + 1}`,
            profileLabel: String(item.profileLabel || item.binding.profileId || '') }))];
    let lastError = null, rejectedResult = null, emptyResult = null;
    const isEmpty = result => !result.lengthLimited && (!result.text.trim() || options.isEmptyOutput?.(result.text) === true);
    // A blank reply must not hide why the fallback connections failed.
    const settle = error => {
        if (rejectedResult) return rejectedResult;
        if (error) throw error;
        return emptyResult;
    };
    for (const [index, attempt] of attempts.entries()) {
        const last = index === attempts.length - 1;
        const failedKey = `agent-model:${attempt.name}:failed`;
        const attemptIdentity = roleplayHash({ identity: options.identity, binding: attempt.binding, modelOverride: attempt.modelOverride, maxTokens: options.maxTokens ?? 8192 });
        const failed = lock(() => readArtifact(context.directories, context.job.id, failedKey));
        if (failed !== undefined && !last) {
            if (failed?.identity !== attemptIdentity) throw fail('The saved Agent fallback record is damaged.');
            lastError = Object.assign(new Error(String(failed.reason || uiText('The Agent connection failed.'))), {
                status: failed.status, code: failed.code, generationOutcome: failed.generationOutcome,
            });
            continue;
        }
        try {
            const result = await runSingleAgentModelStep(context, { ...options, ...attempt });
            const labelled = index > 0 ? { ...result, fallbackIndex: index, fallbackLabel: attempt.profileLabel } : result;
            const empty = isEmpty(labelled);
            if (!empty && !labelled.lengthLimited && (!options.acceptOutput || options.acceptOutput(labelled.text))) return labelled;
            // Saved unsuccessful replies remain available to the caller's repair/error handling.
            // Replaying this step reads them from disk instead of sending the requests again.
            if (empty) emptyResult ??= labelled;
            else rejectedResult ??= labelled;
        } catch (error) {
            if (!canTryFallback(context, error, options)) throw error;
            if (last) return settle(error);
            lastError = error;
            abandonAttempt(context, lock, attempt.name, attemptIdentity, error);
            console.warn(`[Agents] ${options.name} failed on connection ${attempt.binding?.profileId || 'main model'}; trying fallback ${index + 1}.`, error?.message ?? error);
        }
    }
    return settle(lastError ?? (emptyResult ? null : fail(uiText('Every Agent connection failed.'))));
}

/**
 * A failed attempt is never sent again. Its provider step, which may have no result if the
 * connection dropped, is closed as abandoned so the next connection may run.
 */
function abandonAttempt(context, lock, name, identity, error, reason = 'fallback') {
    const key = `agent-model:${name}`;
    lock(() => {
        writeArtifact(context.directories, context.job.id, `${key}:failed`, { identity, reason: String(error?.message ?? error).slice(0, 2000),
            ...(error?.code === 'GENERATION_BLOCKED' ? { code: error.code, generationOutcome: error.generationOutcome } : {}),
            status: Number.isInteger(error?.status) ? error.status : null, failedAt: Date.now() });
        const reference = readArtifact(context.directories, context.job.id, `${key}:provider`);
        const step = reference?.identity === identity && /^provider:[a-f0-9]{64}$/.test(reference?.step) ? reference.step : '';
        if (step && readArtifact(context.directories, context.job.id, step) === undefined) {
            writeArtifact(context.directories, context.job.id, step, { abandoned: true, reason });
        }
        if (step) markProviderSettled(context.directories, context.job.id, step);
    });
}

function reducedOutputLimit(context, binding, lock, requested, error, companion) {
    if (error?.providerStatus !== 400 || context.signal.aborted) return null;
    // Companion notes stay within the chat's reply length. Other Agents may return a whole reply or context, so they keep all the room left.
    if (!companion) return outputTokenRetryLimit(error.message, requested);
    const request = context.job.intent.request;
    const limit = outputTokenRetryLimit(error.message, requested, request?.maxTokens);
    if (!limit || request?.maxTokens != null) return limit;
    // Manual jobs have no accepted reply length. Only the chat's own preset can override the account default.
    const { active, preset } = lock(() => resolveGenerationProfile(context.directories, request?.binding ?? binding));
    const chatLimit = (request?.binding ? preset?.openai_max_tokens : undefined) ?? active?.openai_max_tokens;
    return outputTokenRetryLimit(error.message, requested, chatLimit);
}

/** A single saved connection attempt, including its exact expanded input. */
async function runSingleAgentModelStep(context, { base, account, name, identity, binding, modelOverride = '', maxTokens = 8192,
    macros, tokenizer, fallbackContext = 8192, buildMessages, assertCurrent, generate = runChatProfile, diagnostic = null, partialPrefill = '', companion = false, beforeReply = false }) {
    const lock = callback => withRoleplayAccount(base, account, callback);
    const read = key => lock(() => readArtifact(context.directories, context.job.id, key));
    const save = (key, value) => lock(() => writeArtifact(context.directories, context.job.id, key, value));
    const key = `agent-model:${name}`;
    const inputIdentity = roleplayHash({ identity, binding, modelOverride, maxTokens });
    let completed = read(`${key}:result`);
    if (completed !== undefined) {
        const { hash, ...data } = completed ?? {};
        if (hash !== roleplayHash(data) || data.identity !== inputIdentity || typeof data.text !== 'string') throw fail('The saved Agent result is damaged.');
        return completed;
    }
    context.signal.throwIfAborted();
    const activity = (Array.isArray(diagnostic) ? diagnostic : [diagnostic]).filter(Boolean).slice(0, 8).map(item => beginDiagnosticAgent(context, item));
    let outcome = 'done';
    try {
        let input = read(`${key}:input`);
        if (input === undefined) {
            const environment = createMacroEnvironment(macros, {}, { readOnly: true });
            const material = partialPrefill ? lock(() => resolveGenerationProfile(context.directories, binding)) : null;
            const prefill = prepareHelperPartialPrefill(buildMessages(environment), partialPrefill,
                material && (!material.backend || material.backend === 'chat') ? modelOverride || material.profile.model : '');
            const messages = prefill.messages;
            // Neconyan: a marked trailing assistant message is a prefill; the server drops it when the model cannot accept one.
            if (prefill.active) markAssistantPrefill(messages[messages.length - 1]);
            if (!Array.isArray(messages) || !messages.length || Buffer.byteLength(JSON.stringify(messages)) > 2 * 1024 * 1024) throw fail(uiText('The Agent request is empty or too large.'));
            const limit = lock(() => getChatProfileContextLimit(context.directories, binding)) ?? fallbackContext;
            const counter = await getCounter(tokenizer);
            const tokens = messages.reduce((sum, message) => sum + counter.count(JSON.stringify(message)) + 4, 16);
            const outputTokens = Math.min(maxTokens, limit - tokens - 64);
            if (!Number.isSafeInteger(outputTokens) || outputTokens < 1) throw roleplayError('ROLEPLAY_AGENT_BUDGET', uiText('The complete Agent input does not fit its saved model context.'), 409);
            const data = { identity: inputIdentity, messages, maxTokens: outputTokens, macroState: environment.captureState(),
                ...(prefill.active ? { prefillReply: prefill.reply } : {}) };
            input = { ...data, hash: roleplayHash(data) };
            save(`${key}:input`, input);
        }
        const { hash: inputHash, ...inputData } = input ?? {};
        if (inputHash !== roleplayHash(inputData) || inputData.identity !== inputIdentity || !Array.isArray(inputData.messages)) throw fail('The saved Agent input is damaged.');
        const canReduce = !binding.backend || binding.backend === 'chat';
        // An Agent that runs before the reply fails the job, and only an explicit Retry sends its request again.
        const automatic = !beforeReply && (context.job.type === 'roleplay.reply' || context.job.type === 'roleplay.candidate');
        let reference = read(`${key}:provider`);
        let response;
        if (reference !== undefined) {
            if (reference?.identity !== inputIdentity || !/^provider:[a-f0-9]{64}$/.test(reference?.step)) throw fail('The saved Agent provider reference is damaged.');
            const reduced = reference.reducedMaxTokens;
            if (reduced !== undefined && (!canReduce || !Number.isSafeInteger(reduced) || reduced < 1 || reduced >= input.maxTokens)) throw fail('The saved Agent retry limit is damaged.');
            if (reference.dispatched !== undefined && (!automatic || reduced === undefined || reference.dispatched !== true)) throw fail('The saved Agent dispatch record is damaged.');
            response = read(reference.step);
            if (response === undefined && reference.dispatched) throw fail('The reduced Agent request cannot be repeated automatically.');
        }
        if (response === undefined) {
            const dispatch = limit => {
                context.signal.throwIfAborted();
                if (unresolvedProviderStep(context.directories, context.job.id, { scope: context.providerScope, currentStep: reference?.step })) throw fail(uiText('An uncertain provider result cannot be repeated automatically.'));
                return generate({ context: base, jobContext: context, binding, modelOverride, messages: input.messages, stepNamespace: key,
                    maxTokens: limit, signal: context.signal, stream: false, userName: macros.names?.user ?? 'User',
                    characterName: macros.names?.char ?? 'Assistant', macroEnvironment: createMacroEnvironment(macros, {}, { readOnly: true }),
                    rawOptions: binding.backend && binding.backend !== 'chat' ? {} : { cacheScope: 'auxiliary' },
                    // Checking this caller's scoped signal after the shared gate keeps an individual Stop effective.
                    beforeDispatch: async () => {
                        await assertCurrent?.();
                        context.signal.throwIfAborted();
                        // The automatic post-reply pass clears uncertain steps before it retries the whole phase.
                        if (automatic && limit < input.maxTokens) save(`${key}:provider`, { ...reference, dispatched: true });
                    }, onProviderStep: step => {
                        if (!/^provider:[a-f0-9]{64}$/.test(step)) throw fail('The Agent provider supplied no durable request identity.');
                        const next = { identity: inputIdentity, step, ...(limit < input.maxTokens ? { reducedMaxTokens: limit } : {}) };
                        // Only a confirmed refusal can replace the original step. A resumed retry must match exactly.
                        const replacing = next.reducedMaxTokens !== undefined && reference?.reducedMaxTokens === undefined;
                        if (reference && (replacing ? reference.step === step : roleplayHash(reference) !== roleplayHash(next))) throw fail('The saved Agent provider identity changed.');
                        if (unresolvedProviderStep(context.directories, context.job.id, { scope: context.providerScope, currentStep: step })) throw fail('An uncertain Agent result cannot be repeated automatically.');
                        reference = save(`${key}:provider`, next);
                    } });
            };
            try {
                response = await dispatch(reference?.reducedMaxTokens ?? input.maxTokens);
            } catch (error) {
                if (!canReduce || !reference || reference.reducedMaxTokens !== undefined) throw error;
                const limit = reducedOutputLimit(context, binding, lock, input.maxTokens, error, companion);
                if (!limit) throw error;
                response = await dispatch(limit);
            }
        }
        const blocked = classifyGenerationOutcome(response?.response);
        if (blocked) throw providerBlockedError(blocked);
        if (typeof response?.text !== 'string' || Buffer.byteLength(response.text) > 256 * 1024) throw fail(uiText('The Agent returned no valid bounded text result.'));
        // Neconyan: a prefill the server left out was never continued, so its text is neither completed nor removed from the reply.
        const prefillSkipped = assistantPrefillWasSkipped(response?.response);
        const prefillText = prefillSkipped ? response.text : stripPrefilledReasoning(response.text, input.messages);
        const result = { identity: inputIdentity, inputHash, text: input.prefillReply && !prefillSkipped ? joinHelperPartialPrefill(prefillText, input.prefillReply) : prefillText, lengthLimited: limited(response), macroState: input.macroState,
            profileId: binding.profileId ?? '', model: modelOverride || response.generation?.model || '', completedAt: Date.now() };
        completed = { ...result, hash: roleplayHash(result) };
        save(`${key}:result`, completed);
        return completed;
    } catch (error) {
        outcome = context.signal?.aborted || error?.name === 'AbortError' ? 'cancel' : 'error';
        if (isRoleplayAgentStop(context.signal?.reason) || isRoleplayCompanionStop(context.signal?.reason)) abandonAttempt(context, lock, name, inputIdentity, error, 'stopped');
        throw error;
    } finally { for (const handle of activity) endDiagnosticAgent(handle, outcome); }
}
