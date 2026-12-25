import { MAX_BINDING_TEMPERATURE, withBindingTemperature } from '../generation/profiles.js';
import { runChatProfile } from '../generation/service.js';
import { isDefiniteProviderRefusal, readArtifact, writeArtifact } from '../jobs/artifacts.js';
import { getJob } from '../jobs/store.js';
import { createMacroEnvironment } from '../macros/index.js';
import { captureEnhancedMacros } from '../macros/enhanced.js';
import { captureLabConnection, readLabSettings } from '../labs/sources.js';
import { REASONING_CONTROL_VALUES } from '../../public/scripts/chat-reasoning-capabilities.js';
import { registerOperation } from './jobs.js';
import { operationError, withOperation } from './store.js';
import { uiText } from '../../public/scripts/ui-text.js';

const TEXT_LIMIT = 256 * 1024;
// The active backends whose request builders read a request-local temperature.
const TEMPERATURE_BACKENDS = new Set(['chat', 'text']);

function boundedText(value, tooLong) {
    const text = typeof value === 'string' ? value : '';
    if (Buffer.byteLength(text) > TEXT_LIMIT) throw operationError(tooLong, 413);
    return text;
}

/** Freeze a raw prompt with the saved or acknowledged connection before any provider call. */
export async function captureRawGeneration(base, account, input = {}) {
    const prompt = boundedText(input.prompt, uiText('The prompt is too long.'));
    const systemPrompt = boundedText(input.systemPrompt, uiText('The system prompt is too long.'));
    if (!prompt.trim() && !systemPrompt.trim()) throw operationError('Write a prompt first.', 400);
    const maxTokens = input.maxTokens === undefined || input.maxTokens === null ? 300 : Number(input.maxTokens);
    if (!Number.isSafeInteger(maxTokens) || maxTokens < 1 || maxTokens > 32768) {
        throw operationError('Choose a reply length between 1 and 32768 tokens.', 400);
    }
    const reasoningEffort = input.reasoningEffort ?? null;
    if (reasoningEffort !== null && !REASONING_CONTROL_VALUES.includes(reasoningEffort)) throw operationError('Choose a known reasoning effort.', 400);
    const preserveReasoningBudget = input.preserveReasoningBudget ?? false;
    if (typeof preserveReasoningBudget !== 'boolean') throw operationError('The reasoning budget choice must be true or false.', 400);
    const saved = readLabSettings(base);
    const macros = { macroEnhanced: captureEnhancedMacros(saved), names: { user: String(saved.name1 || 'User'), char: '' }, variables: {}, extra: { chat: [], chatMetadata: {}, characterScope: 'none' } };
    const messages = [
        ...(systemPrompt.trim() ? [{ role: 'system', content: systemPrompt }] : []),
        ...(prompt.trim() ? [{ role: 'user', content: prompt }] : []),
    ];
    const temperature = rawTemperature(input.temperature);
    const captured = await captureLabConnection(base, { profileId: typeof input.profileId === 'string' ? input.profileId : '',
        acknowledgement: input.acknowledgement, maxTokens, messages }, macros);
    let binding = captured.binding;
    let activeTemperature = null;
    if (temperature !== null) {
        // A saved profile carries the temperature on its captured binding; the
        // active connection reads it as a request-local option. Neither is saved.
        if (binding.kind === 'profile') binding = withBindingTemperature(binding, temperature);
        else if (TEMPERATURE_BACKENDS.has(binding.backend)) activeTemperature = temperature;
        else throw operationError(uiText('This connection cannot take a separate temperature.'), 409);
    }
    return { account, binding, macros, maxTokens, messages, ...(reasoningEffort ? { reasoningEffort } : {}), ...(preserveReasoningBudget ? { preserveReasoningBudget } : {}),
        ...(activeTemperature !== null ? { temperature: activeTemperature } : {}) };
}

/** An optional one-call temperature: a finite number from 0 to 2, or nothing to keep the saved one. */
function rawTemperature(value) {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > MAX_BINDING_TEMPERATURE) {
        throw operationError('Choose a temperature between 0 and 2.', 400);
    }
    return value;
}

/**
 * Request-local controls for the provider call. The reasoning controls only exist for the
 * acknowledged active Chat Completion connection: a saved profile has no shared allowance to
 * keep, and a text connection has no separate thinking budget on the server. A temperature
 * reaches the active Chat or Text Completion connection here; a saved profile already carries
 * its own on the binding.
 */
function rawRequestOptions(plan) {
    const active = plan.binding.kind === 'active';
    const activeChat = active && plan.binding.backend === 'chat';
    const activeTemperature = active && TEMPERATURE_BACKENDS.has(plan.binding.backend) && Number.isFinite(plan.temperature);
    const rawOptions = {
        ...(plan.reasoningEffort && activeChat ? { reasoningEffort: plan.reasoningEffort } : {}),
        ...(plan.preserveReasoningBudget && activeChat ? { preserveReasoningBudget: true } : {}),
        ...(activeTemperature ? { temperature: plan.temperature } : {}),
    };
    return Object.keys(rawOptions).length ? { rawOptions } : {};
}

export async function runRawGeneration(context, plan, { generate = runChatProfile } = {}) {
    const saved = readArtifact(context.directories, context.job.id, 'raw-reply');
    if (saved !== undefined) return saved;
    await context.progress({ stage: 'Writing a background reply', completed: 0, total: 1 });
    let response;
    try {
        response = await generate({ context: { directories: context.directories, owner: context.owner }, jobContext: context,
            binding: plan.binding, messages: plan.messages, maxTokens: plan.maxTokens,
            macroEnvironment: createMacroEnvironment(plan.macros), userName: plan.macros.names.user, characterName: '',
            ...rawRequestOptions(plan),
            signal: context.signal, stepNamespace: 'raw', beforeDispatch: () => withOperation(context, () => {}) });
    } catch (error) {
        if (error?.code !== 'PROVIDER_OUTCOME_UNKNOWN'
            && getJob(context.directories, context.job.id)?.recoverability !== 'unknown-outcome'
            && isDefiniteProviderRefusal(error?.providerStatus ?? error?.status)) {
            error.operationRefused = true;
        }
        throw error;
    }
    const text = String(typeof response === 'string' ? response : response?.text ?? '').trim();
    if (!text) throw Object.assign(operationError('The model returned an empty reply.', 422), { operationRefused: true });
    const result = { text };
    writeArtifact(context.directories, context.job.id, 'raw-reply', result);
    await context.progress({ stage: 'Writing a background reply', completed: 1, total: 1 });
    return result;
}

registerOperation('raw-generation', {
    label: 'Write a background reply',
    capture: captureRawGeneration,
    run: runRawGeneration,
});
