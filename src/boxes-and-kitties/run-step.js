// One model step of a Boxes & Kitties job (plan 5.6). The step either returns
// a checked value from the model, a repaired value after one specific repair
// request, or the module's deterministic fallback. It never throws for a bad
// reply; only an aborted job stops it.

import { createMacroEnvironment } from '../macros/index.js';
import {
    DEFAULT_CONCURRENCY_PROFILE,
    createSlotLimiter,
    normaliseConcurrency,
    withProviderScope,
} from './concurrency.js';

const REFUSAL = /^\s*(?:I'm sorry|I am sorry|I can(?:not|'t) (?:help|continue|write|do that)|As an AI\b)/i;
const THINK_BLOCK = /<(think|thinking|reasoning)>[\s\S]*?<\/\1>/gi;
const OPEN_THINK = /<(?:think|thinking|reasoning)>[\s\S]*$/i;
const CLOSE_THINK = /^[\s\S]*?<\/(?:think|thinking|reasoning)>/i;

/**
 * The smallest output budget a step asks for. Reasoning models spend their
 * thinking from the same budget, so a small cap ends the reply before the
 * prose starts. Prose length is set by the prompt, not by this number.
 */
export const BK_OUTPUT_FLOOR = 16384;

export function createStepContext({
    directories = null,
    signal = null,
    onStep = null,
    artifacts = new Map(),
    usage = null,
    decision = null,
    limits = null,
    concurrency = DEFAULT_CONCURRENCY_PROFILE,
    durableJob = null,
    providerScope = null,
    limiter = null,
} = {}) {
    const profile = normaliseConcurrency(concurrency);
    const effectiveLimiter = limiter ?? (profile === 'single-slot' ? createSlotLimiter(1) : null);
    return {
        directories,
        signal,
        // Optional progress callback: ({ step, phase, label?, attempt? }) => void.
        onStep: typeof onStep === 'function' ? onStep : null,
        // The Decision role connection (decision.js), or null when it is off.
        decision,
        // The connection's own output and context limits: { configured, context }.
        limits,
        // Concurrency profile ('parallel' or 'single-slot') for turn and setup fan-out.
        concurrency: profile,
        // Optional durable job handle ({ directories, job, signal }) for providerScope reuse.
        durableJob,
        providerScope,
        limiter: effectiveLimiter,
        artifacts,
        usage: usage ?? { requests: 0, repairs: 0, fallbacks: 0, tokensIn: 0, tokensOut: 0 },
    };
}

function positive(value) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? Math.floor(number) : null;
}

/**
 * The output budget for one request: at least BK_OUTPUT_FLOOR, or the
 * connection's own higher limit. A known context window that cannot hold
 * the prompt plus that budget lowers it, so a small local model still runs.
 */
export function outputBudget(limits, moduleMax, messages = []) {
    let budget = Math.max(BK_OUTPUT_FLOOR, positive(moduleMax) ?? 0, positive(limits?.configured) ?? 0);
    const context = positive(limits?.context);
    if (context) {
        const prompt = messageTokens(messages);
        const room = context - Math.ceil(prompt * 1.1) - 64;
        if (room < budget) budget = Math.max(room, Math.min(positive(moduleMax) ?? 256, budget));
    }
    return budget;
}

/** Visible reply text without thinking blocks some providers leave inline. */
export function visibleReply(text) {
    let value = String(text ?? '').replace(THINK_BLOCK, '');
    if (!/<(?:think|thinking|reasoning)>/i.test(value)) value = value.replace(CLOSE_THINK, '');
    return value.replace(OPEN_THINK, '').trim();
}

/**
 * The non-secret reason a step fell back, for the notice the player sees.
 * @returns {'no_connection'|'model_error'|'empty_reply'|'timeout'|'skipped'}
 */
export function fallbackReason(errors = []) {
    const list = Array.isArray(errors) ? errors : [];
    if (list.includes('no-model')) return 'no_connection';
    if (list.includes('timeout')) return 'timeout';
    if (list.includes('skipped')) return 'skipped';
    if (list.includes('provider') || list.includes('prompt')) return 'model_error';
    if (list.includes('empty')) return 'empty_reply';
    return 'model_error';
}

function isAbort(error, signal) {
    return Boolean(signal?.aborted) || error?.name === 'AbortError';
}

function messageTokens(messages) {
    return Math.ceil(messages.reduce((sum, message) => sum + String(message.content ?? '').length, 0) / 4);
}

function narratorMacroEnvironment() {
    return createMacroEnvironment(
        { names: { user: 'Player', char: 'Game Master' }, extra: { characterScope: 'none' } },
        {},
        { readOnly: true },
    );
}

/** Request options that switch model reasoning off for every binding kind. */
export function reasoningOptions(binding) {
    if (binding?.backend && binding.backend !== 'chat') return {};
    if (binding?.kind === 'active') return { rawOptions: { reasoningEffort: 'none' } };
    return { overridePayload: { reasoning_effort: 'none' } };
}

async function callModel(jobContext, { generate, binding, messages, maxTokens, stepNamespace }) {
    const usage = jobContext.usage;
    usage.requests += 1;
    usage.tokensIn += messageTokens(messages);
    const activeChat = binding?.kind === 'active' && (!binding?.backend || binding.backend === 'chat');
    const scoped = (jobContext.durableJob || jobContext.job?.id) ? withProviderScope(jobContext) : jobContext;
    const durablePayload = scoped?.durableJob && scoped?.providerScope
        ? {
            jobContext: {
                ...scoped.durableJob,
                signal: jobContext.signal ?? scoped.durableJob.signal,
                providerScope: scoped.providerScope,
            },
        }
        : {};
    const request = {
        context: { directories: jobContext.directories },
        binding,
        messages,
        maxTokens: outputBudget(jobContext.limits, maxTokens, messages),
        macroEnvironment: narratorMacroEnvironment(),
        signal: jobContext.signal ?? undefined,
        stepNamespace,
        generationType: 'quiet',
        ...(activeChat ? { preparedMessages: true } : {}),
        ...durablePayload,
        ...reasoningOptions(binding),
    };
    const invoke = () => generate(request);
    const result = jobContext.limiter
        ? await jobContext.limiter.run(invoke, { signal: jobContext.signal })
        : await invoke();
    if (jobContext.signal?.aborted) {
        const error = new Error('aborted');
        error.name = 'AbortError';
        throw error;
    }
    const text = visibleReply(typeof result?.text === 'string' ? result.text : '');
    usage.tokensOut += Math.ceil(text.length / 4);
    if (result?.outcome || !text.trim()) return { text: '', failed: true, model: result?.model ?? null };
    return { text, failed: false, model: result?.model ?? result?.response?.model ?? null };
}

function check(module, text, ctx) {
    if (REFUSAL.test(text)) return { ok: false, errors: ['refusal'] };
    let parsed;
    try {
        parsed = module.parse(text, ctx);
    } catch (error) {
        return { ok: false, errors: Array.isArray(error?.errors) ? error.errors : ['malformed'] };
    }
    const verdict = module.validate(parsed, ctx);
    return verdict.ok ? { ok: true, value: verdict.value ?? parsed, advisories: verdict.advisories ?? [] } : { ok: false, errors: verdict.errors ?? ['invalid'] };
}

function withoutPrefill(messages) {
    const last = messages[messages.length - 1];
    return last?.role === 'assistant' ? messages.slice(0, -1) : messages;
}

/**
 * One rewrite of a value that passed the code checks but failed a later
 * check (the J3 narration check): the model sees its own reply and the hint,
 * and the rewrite is checked by the module again. The module's fallback
 * comes back when the rewrite cannot be used.
 * @param {{module: object, ctx: object, binding?: object|null, namespace: string, generate?: Function|null,
 *   previous: string, hint: string, tag?: string}} step
 * @returns {Promise<{value: object, source: 'repair'|'fallback', model: string|null, errors: string[], advisories: string[]}>}
 */
export async function runBkRewrite(jobContext, { module, ctx, binding = null, namespace, generate = null, previous, hint, tag = 'rewrite' }) {
    const key = `bk-step:${namespace}:${module.id}:${tag}`;
    if (jobContext.artifacts?.has(key)) return jobContext.artifacts.get(key);
    const save = artifact => {
        jobContext.artifacts?.set(key, artifact);
        return artifact;
    };
    const fallback = errors => {
        jobContext.usage.fallbacks += 1;
        return save({ value: module.fallback(ctx), source: 'fallback', model: null, errors, advisories: [] });
    };
    if (!binding || typeof generate !== 'function') return fallback(['no-model']);
    let built;
    try {
        built = module.buildMessages(ctx);
    } catch (error) {
        return fallback([error?.code ?? 'prompt']);
    }
    jobContext.usage.repairs += 1;
    jobContext.onStep?.({ step: `${module.id}:rewrite`, phase: 'polishing', attempt: 1 });
    const messages = [
        ...withoutPrefill(built.messages),
        { role: 'assistant', content: String(previous ?? '').slice(0, 4000) },
        { role: 'user', content: hint },
        ...(built.prefill ? [{ role: 'assistant', content: built.prefill }] : []),
    ];
    let reply;
    try {
        reply = await callModel(jobContext, { generate, binding, messages, maxTokens: module.maxTokens, stepNamespace: `${namespace}:${module.id}:${tag}` });
    } catch (error) {
        if (isAbort(error, jobContext.signal)) throw error;
        return fallback(['provider']);
    }
    if (reply.failed) return fallback(['empty']);
    const verdict = check(module, reply.text, ctx);
    if (!verdict.ok) return fallback(verdict.errors);
    return save({ value: verdict.value, source: 'repair', model: reply.model, errors: [], advisories: verdict.advisories });
}

/**
 * Runs one module as a model step.
 * @param {{directories?: object, signal?: AbortSignal, artifacts: Map, usage: object}} jobContext
 * @param {{module: object, ctx: object, binding?: object|null, namespace: string, generate?: Function|null}} step
 * @returns {Promise<{value: object, source: 'model'|'repair'|'fallback', model: string|null, errors: string[], advisories: string[]}>}
 */
export async function runBkModelStep(jobContext, { module, ctx, binding = null, namespace, generate = null, allowRetry = true, countFallback = true }) {
    const key = `bk-step:${namespace}:${module.id}`;
    if (jobContext.artifacts?.has(key)) return jobContext.artifacts.get(key);

    const save = artifact => {
        jobContext.artifacts?.set(key, artifact);
        return artifact;
    };
    const fallback = errors => {
        if (countFallback) jobContext.usage.fallbacks += 1;
        return save({ value: module.fallback(ctx), source: 'fallback', model: null, errors, advisories: [] });
    };

    if (!binding || typeof generate !== 'function') return save({ value: module.fallback(ctx), source: 'fallback', model: null, errors: ['no-model'], advisories: [] });

    let built;
    try {
        built = module.buildMessages(ctx);
    } catch (error) {
        return fallback([error?.code ?? 'prompt']);
    }

    jobContext.onStep?.({ step: module.id, phase: 'calling', attempt: 1 });
    let first;
    try {
        first = await callModel(jobContext, { generate, binding, messages: built.messages, maxTokens: module.maxTokens, stepNamespace: `${namespace}:${module.id}` });
    } catch (error) {
        if (isAbort(error, jobContext.signal)) throw error;
        return fallback(['provider']);
    }
    let errors = ['empty'];
    if (!first.failed) {
        const verdict = check(module, first.text, ctx);
        if (verdict.ok) return save({ value: verdict.value, source: 'model', model: first.model, errors: [], advisories: verdict.advisories });
        errors = verdict.errors;
    }

    if (!allowRetry) return fallback(errors);

    jobContext.usage.repairs += 1;
    jobContext.onStep?.({ step: module.id, phase: 'retrying', attempt: 2 });
    const repairMessages = [
        ...withoutPrefill(built.messages),
        ...(first.text ? [{ role: 'assistant', content: `${built.prefill ?? ''}${first.text}`.slice(0, 4000) }] : []),
        { role: 'user', content: module.repairHint(errors) },
        ...(built.prefill ? [{ role: 'assistant', content: built.prefill }] : []),
    ];
    let second;
    try {
        second = await callModel(jobContext, { generate, binding, messages: repairMessages, maxTokens: module.maxTokens, stepNamespace: `${namespace}:${module.id}:repair` });
    } catch (error) {
        if (isAbort(error, jobContext.signal)) throw error;
        return fallback([...errors, 'provider']);
    }
    if (!second.failed) {
        const verdict = check(module, second.text, ctx);
        if (verdict.ok) return save({ value: verdict.value, source: 'repair', model: second.model, errors, advisories: verdict.advisories });
        errors = [...new Set([...errors, ...verdict.errors])];
    }
    return fallback(errors);
}
