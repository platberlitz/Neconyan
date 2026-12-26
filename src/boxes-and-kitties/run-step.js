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
import { failureDetail, finalUserMessages } from './llm-dispatch.js';
import fs from 'node:fs';
import path from 'node:path';

import { BK_OUTPUT_FLOOR, PROMPT_ESTIMATE_MARGIN, PROMPT_OVERHEAD_TOKENS } from './budget.js';
import { buildRouteNotice, promptProcessingOf, promptProcessingOverride, roleForModuleId } from './model-routing.js';
import { autoCorrectNarrationText, dedupeErrors } from './modules/narration-autocorrect.js';

const REFUSAL = /^\s*(?:I'm sorry|I am sorry|I can(?:not|'t) (?:help|continue|write|do that)|As an AI\b)/i;
const THINK_BLOCK = /<(think|thinking|reasoning)>[\s\S]*?<\/\1>/gi;
const OPEN_THINK = /<(?:think|thinking|reasoning)>[\s\S]*$/i;
const CLOSE_THINK = /^[\s\S]*?<\/(?:think|thinking|reasoning)>/i;

/**
 * The smallest output budget a step asks for (BK_OUTPUT_FLOOR, 16,384).
 * Reasoning models spend their thinking from the same budget, so a small cap
 * ends the reply before the prose starts. Prose length is set by the prompt,
 * not by this number.
 */
export { BK_OUTPUT_FLOOR };

export function createStepContext({
    directories = null,
    signal = null,
    onStep = null,
    onRouteNotice = null,
    onArtifact = null,
    artifacts = new Map(),
    usage = null,
    decision = null,
    limits = null,
    routes = null,
    concurrency = DEFAULT_CONCURRENCY_PROFILE,
    durableJob = null,
    providerScope = null,
    limiter = null,
    attemptTimeoutMs = null,
    deadlineAt = null,
    checkFence = null,
} = {}) {
    const profile = normaliseConcurrency(concurrency);
    const effectiveLimiter = limiter ?? (profile === 'single-slot' ? createSlotLimiter(1) : null);
    return {
        directories,
        signal,
        // Optional progress callback: ({ step, phase, label?, attempt? }) => void.
        onStep: typeof onStep === 'function' ? onStep : null,
        // Optional route notice callback: (notice) => void.
        onRouteNotice: typeof onRouteNotice === 'function' ? onRouteNotice : null,
        // Optional artifact persistence hook: (key, artifact) => void.
        onArtifact: typeof onArtifact === 'function' ? onArtifact : null,
        // Recorded compact route notices emitted during this job.
        routeHistory: [],
        // The Decision role connection (decision.js), or null when it is off.
        decision,
        // The connection's own output and context limits: { configured, context }.
        limits,
        // Per-role resolved candidate chains: { story, proofreader, humaniser }.
        routes,
        // Concurrency profile ('parallel' or 'single-slot') for turn and setup fan-out.
        concurrency: profile,
        // Optional durable job handle ({ directories, job, signal }) for providerScope reuse.
        durableJob,
        providerScope,
        limiter: effectiveLimiter,
        // Optional per-attempt timeout and total operation deadline (ms).
        attemptTimeoutMs: Number.isFinite(attemptTimeoutMs) && attemptTimeoutMs > 0 ? Math.floor(attemptTimeoutMs) : null,
        deadlineAt: Number.isFinite(deadlineAt) && deadlineAt > 0 ? Math.floor(deadlineAt) : null,
        // Optional fence check () => boolean; returning true stops immediately without launching fallbacks.
        checkFence: typeof checkFence === 'function' ? checkFence : null,
        artifacts,
        usage: usage ?? { requests: 0, repairs: 0, fallbacks: 0, tokensIn: 0, tokensOut: 0 },
    };
}

function positive(value) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? Math.floor(number) : null;
}

/** Time kept back from the job deadline when optional work (editors, card refinement) runs. */
export const OPTIONAL_STEP_RESERVE_MS = 30_000;

/**
 * A step context for optional work whose deadline ends strictly before the
 * job's own, so a slow editor gives up while the valid primary result can
 * still be committed. Null when no time is left for optional work.
 */
export function optionalStepContext(jobContext) {
    if (!jobContext?.deadlineAt) return jobContext ?? null;
    const remaining = jobContext.deadlineAt - Date.now();
    const deadlineAt = jobContext.deadlineAt - Math.min(OPTIONAL_STEP_RESERVE_MS, Math.floor(remaining / 2));
    return deadlineAt > Date.now() ? { ...jobContext, deadlineAt } : null;
}

/**
 * The output budget for one request: always at least BK_OUTPUT_FLOOR (16,384),
 * or the connection's own higher limit. Never clamps below BK_OUTPUT_FLOOR even
 * under context pressure; candidates whose context window cannot fit the prompt
 * plus this reserve are skipped with `context_too_small`.
 */
export function outputBudget(limits, moduleMax) {
    return Math.max(BK_OUTPUT_FLOOR, positive(moduleMax) ?? 0, positive(limits?.configured) ?? 0);
}

/**
 * Checks whether the prompt plus the reserved output floor fits a candidate's
 * known context window. Unknown context windows always return `{ fits: true }`.
 */
export function contextFitsBudget(limits, messages = [], reservedOutput = BK_OUTPUT_FLOOR) {
    const context = positive(limits?.context);
    if (!context) return { fits: true, context: null, promptTokens: messageTokens(messages), reservedOutput };
    const promptTokens = messageTokens(messages);
    const required = Math.ceil(promptTokens * PROMPT_ESTIMATE_MARGIN) + PROMPT_OVERHEAD_TOKENS + Math.max(BK_OUTPUT_FLOOR, positive(reservedOutput) ?? BK_OUTPUT_FLOOR);
    return {
        fits: required <= context,
        context,
        promptTokens,
        reservedOutput: Math.max(BK_OUTPUT_FLOOR, positive(reservedOutput) ?? BK_OUTPUT_FLOOR),
        required,
    };
}

/**
 * Counts what the compiler left out to fit the context window, by kind
 * (lore, web, guests, recent-turn, summary and the optional style layers).
 * Null when the whole prompt was sent.
 */
export function trimCounts(trimmed) {
    if (!Array.isArray(trimmed) || !trimmed.length) return null;
    const counts = {};
    for (const id of trimmed) counts[id] = (counts[id] ?? 0) + 1;
    return counts;
}

/**
 * A prompt that could not be built. One that does not fit the context window
 * even after optional context was left out reports context_too_small with the
 * tokens it needs, so the notice tells the player what to change.
 */
export function promptBuildFailure(error) {
    if (error?.code === 'over_budget') {
        return { errors: ['context_too_small'], detail: failureDetail({ kind: 'context', ...error }) };
    }
    return { errors: [error?.code ?? 'prompt'], detail: '' };
}

/** Visible reply text without thinking blocks some providers leave inline. */
export function visibleReply(text) {
    let value = String(text ?? '').replace(THINK_BLOCK, '');
    if (!/<(?:think|thinking|reasoning)>/i.test(value)) value = value.replace(CLOSE_THINK, '');
    return value.replace(OPEN_THINK, '').trim();
}

/**
 * The non-secret reason a step fell back, for the notice the player sees.
 * A reply that came back but failed the table checks says so.
 * @returns {'no_connection'|'model_error'|'empty_reply'|'timeout'|'skipped'|'context_too_small'|'checks_failed'}
 */
export function fallbackReason(errors = []) {
    const list = Array.isArray(errors) ? errors : [];
    if (list.includes('no-model') || list.includes('profile_unavailable') || list.includes('no_connection')) return 'no_connection';
    if (list.includes('timeout')) return 'timeout';
    if (list.includes('skipped')) return 'skipped';
    if (list.includes('context_too_small')) return 'context_too_small';
    if (list.includes('provider') || list.includes('prompt')) return 'model_error';
    if (list.includes('empty')) return 'empty_reply';
    return list.length ? 'checks_failed' : 'model_error';
}

function isAbort(error, signal) {
    return Boolean(signal?.aborted) || error?.name === 'AbortError' || error?.code === 'CAMPAIGN_FENCED';
}

function isOutcomeUnknown(errorOrResult) {
    if (!errorOrResult) return false;
    return errorOrResult.code === 'PROVIDER_OUTCOME_UNKNOWN'
        || errorOrResult.outcome === 'provider_outcome_unknown'
        || errorOrResult.outcome === 'PROVIDER_OUTCOME_UNKNOWN';
}

function isTimeoutError(error) {
    return error?.name === 'BkAttemptTimeout' || error?.code === 'BK_ATTEMPT_TIMEOUT' || error?.code === 'ETIMEDOUT';
}

function makeAbortError(reason = 'aborted') {
    const error = new Error(typeof reason === 'string' ? reason : 'aborted');
    error.name = 'AbortError';
    return error;
}

function makeAttemptTimeoutError(limitMs = null) {
    const error = new Error('Model attempt timed out.');
    error.name = 'BkAttemptTimeout';
    error.code = 'BK_ATTEMPT_TIMEOUT';
    error.limitMs = limitMs;
    return error;
}

/** The readable reason an attempt threw, for the notice the player sees. */
function thrownDetail(error) {
    return failureDetail(isTimeoutError(error) ? { kind: 'timeout', limitMs: error?.limitMs } : error);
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

/**
 * Request options that switch model reasoning off for every binding kind.
 * With `think` (a Campaign Builder planning step with 'Let the model think
 * while planning' on) there is no override, so the connection's own thinking
 * level applies; the app never picks an effort level of its own.
 */
export function reasoningOptions(binding, { think = false } = {}) {
    if (think === true) return {};
    if (binding?.backend && binding.backend !== 'chat') return {};
    if (binding?.kind === 'active') return { rawOptions: { reasoningEffort: 'none' } };
    return { overridePayload: { reasoning_effort: 'none' } };
}

/**
 * Every request option a Boxes & Kitties call adds: reasoning off (unless the
 * step may think), and Merge in place of `Single user message` so the story
 * rules stay a system message. Only this request changes; the saved profile
 * keeps its own setting.
 */
export function modelRequestOptions(binding, promptMode = '', { think = false } = {}) {
    const options = reasoningOptions(binding, { think });
    if (binding?.backend && binding.backend !== 'chat') return options;
    const prompt = promptProcessingOverride(promptMode);
    if (Object.keys(prompt).length === 0) return options;
    return { ...options, overridePayload: { ...options.overridePayload, ...prompt } };
}

// Read once per job and connection: the account's settings file can be large.
const promptModes = new WeakMap();

function promptModeFor(jobContext, binding) {
    if (binding?.backend && binding.backend !== 'chat') return '';
    const root = jobContext?.directories?.root;
    if (!root || !jobContext || typeof jobContext !== 'object') return '';
    let modes = promptModes.get(jobContext);
    if (!modes) {
        modes = new Map();
        promptModes.set(jobContext, modes);
    }
    const key = `${binding?.kind || ''}|${binding?.profileId || ''}`;
    if (!modes.has(key)) {
        let settings = {};
        try {
            settings = JSON.parse(fs.readFileSync(path.join(root, 'settings.json'), 'utf8')) || {};
        } catch {
            settings = {};
        }
        modes.set(key, promptProcessingOf(settings, binding));
    }
    return modes.get(key);
}

function remainingDeadlineMs(jobContext) {
    if (!jobContext?.deadlineAt) return null;
    return jobContext.deadlineAt - Date.now();
}

function effectiveAttemptLimitMs(jobContext) {
    const rem = remainingDeadlineMs(jobContext);
    if (rem !== null && rem <= 0) return 0;
    const perAttempt = jobContext?.attemptTimeoutMs ?? null;
    if (perAttempt && rem !== null) return Math.min(perAttempt, rem);
    return perAttempt ?? rem;
}

function withAttemptTimeout(limitMs, parentSignal, work) {
    if (!limitMs || limitMs <= 0) return work(parentSignal ?? undefined);
    const controller = new AbortController();
    let timer = null;
    let onParent = null;
    const stop = new Promise((_resolve, reject) => {
        timer = setTimeout(() => {
            const timeoutErr = makeAttemptTimeoutError(limitMs);
            controller.abort(timeoutErr);
            reject(timeoutErr);
        }, limitMs);
        timer.unref?.();
        if (parentSignal) {
            onParent = () => {
                controller.abort(parentSignal.reason);
                reject(makeAbortError(parentSignal.reason));
            };
            if (parentSignal.aborted) onParent();
            else parentSignal.addEventListener('abort', onParent, { once: true });
        }
    });
    stop.catch(() => undefined);
    return Promise.race([work(controller.signal), stop]).finally(() => {
        clearTimeout(timer);
        if (parentSignal && onParent) parentSignal.removeEventListener('abort', onParent);
    });
}

async function callModel(jobContext, { generate, binding, limits, messages: drafted, maxTokens, stepNamespace, stream = false, onStream = null, think = false }) {
    if (jobContext.signal?.aborted || jobContext.checkFence?.()) throw makeAbortError();
    // Every request leaves here, and none ends on an assistant prefill.
    const messages = finalUserMessages(drafted);
    const budget = outputBudget(limits ?? jobContext.limits, maxTokens);
    const fit = contextFitsBudget(limits ?? jobContext.limits, messages, budget);
    if (!fit.fits) {
        return { text: '', failed: true, failureReason: 'context_too_small', detail: failureDetail({ kind: 'context', ...fit }), model: null };
    }

    const limitMs = effectiveAttemptLimitMs(jobContext);
    if (limitMs === 0) {
        return { text: '', failed: true, failureReason: 'deadline_expired', terminal: true, detail: failureDetail({ kind: 'timeout' }), model: null };
    }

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
    const wantStream = Boolean(stream && typeof onStream === 'function');
    const requestOptions = modelRequestOptions(binding, promptModeFor(jobContext, binding), { think });

    const invokeWithSignal = attemptSignal => {
        const request = {
            context: { directories: jobContext.directories },
            binding,
            messages,
            maxTokens: budget,
            macroEnvironment: narratorMacroEnvironment(),
            signal: attemptSignal ?? undefined,
            stepNamespace,
            generationType: 'quiet',
            ...(activeChat ? { preparedMessages: true } : {}),
            ...(wantStream
                ? {
                    stream: true,
                    onStream: snapshot => {
                        if (attemptSignal?.aborted || jobContext.signal?.aborted || jobContext.checkFence?.()) return;
                        onStream(snapshot);
                    },
                }
                : {}),
            ...durablePayload,
            ...requestOptions,
        };
        return generate(request);
    };

    const run = () => withAttemptTimeout(limitMs, jobContext.signal, invokeWithSignal);
    const result = jobContext.limiter
        ? await jobContext.limiter.run(run, { signal: jobContext.signal })
        : await run();

    if (jobContext.signal?.aborted || jobContext.checkFence?.()) {
        throw makeAbortError();
    }
    if (isOutcomeUnknown(result)) {
        return { text: '', failed: true, failureReason: 'provider_outcome_unknown', terminal: true, model: result?.model ?? null };
    }
    const text = visibleReply(typeof result?.text === 'string' ? result.text : '');
    usage.tokensOut += Math.ceil(text.length / 4);
    if (result?.outcome || !text.trim()) {
        const detail = failureDetail(result?.outcome
            ? { kind: 'outcome', outcome: result.outcome }
            : { kind: 'empty', reasoning: Boolean(result?.reasoning || result?.reasoning_content) });
        return { text: '', failed: true, failureReason: 'empty', detail, model: result?.model ?? null };
    }
    return { text, failed: false, failureReason: null, model: result?.model ?? result?.response?.model ?? null };
}

const TAGGED_NARRATION_MODULES = new Set([
    'narration',
    'opening',
    'battle-narration',
    'epilogue',
    'opening-arrival',
    'opening-scene',
    'narration-reaction',
    'narration-continuation',
    'battle-impact',
    'battle-aftermath',
]);
const TERMINAL_STEP_ERRORS = new Set(['provider_outcome_unknown', 'deadline_expired', 'timeout', 'aborted']);

/** True when a step failure must halt further model/fallback attempts immediately. */
export function isTerminalStepError(errors) {
    return Array.isArray(errors) && errors.some(code => TERMINAL_STEP_ERRORS.has(code));
}

function check(module, text, ctx) {
    if (REFUSAL.test(text)) return { ok: false, errors: ['refusal'] };
    const runOnce = (candidateText) => {
        let parsed;
        try {
            parsed = module.parse(candidateText, ctx);
        } catch (error) {
            return { ok: false, errors: Array.isArray(error?.errors) ? error.errors : ['malformed'] };
        }
        const verdict = module.validate(parsed, ctx);
        if (verdict.ok) return { ok: true, value: verdict.value ?? parsed, advisories: verdict.advisories ?? [] };
        if (verdict.soft) return { ok: false, soft: true, value: verdict.value ?? parsed, advisories: verdict.advisories ?? [], errors: verdict.errors ?? [], shortfall: verdict.shortfall ?? null, missing: verdict.missing ?? [] };
        return { ok: false, errors: verdict.errors ?? ['invalid'] };
    };
    const first = runOnce(text);
    if (first.ok || !TAGGED_NARRATION_MODULES.has(module?.id)) return first;
    // Bounded deterministic local repair of unambiguous wrapper/tag syntax on narration modules only.
    const corrected = autoCorrectNarrationText(text);
    if (!corrected.changed) return first;
    const second = runOnce(corrected.text);
    if (second.ok) return { ...second, autoCorrected: corrected.fixes };
    return first;
}

// A soft verdict is valid prose that only misses the chosen length, the
// exchange count or a main who is due. The closer of two such drafts is kept,
// and a draft that brings every due main in beats one that does not.
function fullerSoft(a, b) {
    if (!a) return b;
    if (!b) return a;
    const score = s => (s.shortfall ? s.shortfall.exchanges * 1000 + s.shortfall.words : 1e9) - (s.missing?.length ?? 0) * 1e12;
    return score(b) > score(a) ? b : a;
}

// The failed reply as the model wrote it, with the requested prefix added
// only when the reply does not already begin with it.
export function withReplyPrefix(text, prefill) {
    const reply = String(text ?? '');
    const prefix = String(prefill ?? '');
    if (!prefix.trim() || reply.trimStart().startsWith(prefix.trim())) return reply;
    return `${prefix}${reply}`;
}

function withoutPrefill(messages) {
    const last = messages[messages.length - 1];
    return last?.role === 'assistant' ? messages.slice(0, -1) : messages;
}

function candidatesForStep(jobContext, module, explicitBinding, explicitRoute) {
    const role = roleForModuleId(module?.id);
    const route = explicitRoute ?? jobContext?.routes?.[role] ?? null;
    if (route) {
        if (route.offline) return { role, offline: true, candidates: [] };
        const list = Array.isArray(route.candidates) ? route.candidates : [];
        return { role, offline: false, candidates: list };
    }
    if (!explicitBinding) return { role, offline: false, candidates: [] };
    return {
        role,
        offline: false,
        candidates: [{
            role,
            choice: explicitBinding.kind === 'profile' ? { kind: 'profile', profileId: explicitBinding.profileId } : { kind: 'active' },
            profileId: explicitBinding.kind === 'profile' ? (explicitBinding.profileId ?? null) : null,
            label: explicitBinding.kind === 'profile' ? String(explicitBinding.profileId || 'profile') : 'active',
            binding: explicitBinding,
            limits: jobContext?.limits ?? null,
            isFallback: false,
            unavailableReason: null,
        }],
    };
}

function emitRouteNotice(jobContext, fields) {
    const notice = buildRouteNotice(fields);
    if (Array.isArray(jobContext?.routeHistory)) {
        jobContext.routeHistory.push(notice);
    }
    jobContext?.onRouteNotice?.(notice);
    return notice;
}

function stepNamespaceFor(namespace, moduleId, attemptIndex, suffix = '') {
    const base = attemptIndex === 0 ? `${namespace}:${moduleId}` : `${namespace}:${moduleId}:fb${attemptIndex}`;
    return suffix ? `${base}:${suffix}` : base;
}

/**
 * One rewrite of a value that passed the code checks but failed a later
 * check (the J3 narration check): the model sees its own reply and the hint,
 * and the rewrite is checked by the module again. Bounded fallback candidates
 * are tried in order when the primary candidate fails cleanly.
 */
export async function runBkRewrite(jobContext, {
    module,
    ctx,
    binding = null,
    route = null,
    namespace,
    generate = null,
    previous,
    hint,
    tag = 'rewrite',
    startIndex = 0,
    skipIndices = null,
    priorAttempts = [],
    deferNotice = false,
}) {
    const key = `bk-step:${namespace}:${module.id}:${tag}`;
    if (jobContext.artifacts?.has(key)) return jobContext.artifacts.get(key);
    const save = artifact => {
        jobContext.artifacts?.set(key, artifact);
        return artifact;
    };
    let lastDetail = '';
    const fallback = (errors, routeMeta = null) => {
        jobContext.usage.fallbacks += 1;
        return save({
            value: module.fallback(ctx),
            source: 'fallback',
            model: null,
            errors: dedupeErrors(errors),
            advisories: [],
            ...(lastDetail ? { detail: lastDetail } : {}),
            ...(routeMeta ? { route: routeMeta } : {}),
        });
    };

    const resolved = candidatesForStep(jobContext, module, binding, route);
    if (resolved.offline || !resolved.candidates.length || typeof generate !== 'function') {
        return fallback(['no-model']);
    }

    let built;
    try {
        built = module.buildMessages(ctx);
    } catch (error) {
        const failure = promptBuildFailure(error);
        lastDetail = failure.detail || lastDetail;
        return fallback(failure.errors);
    }

    jobContext.usage.repairs += 1;
    const messages = [
        ...withoutPrefill(built.messages),
        { role: 'assistant', content: String(previous ?? '') },
        { role: 'user', content: hint },
        ...(built.prefill ? [{ role: 'assistant', content: built.prefill }] : []),
    ];

    const startedAt = Date.now();
    const totalAttempts = resolved.candidates.length;
    const allErrors = [];
    const attempts = Array.isArray(priorAttempts) ? [...priorAttempts] : [];
    const skip = skipIndices instanceof Set ? skipIndices : new Set(Array.isArray(skipIndices) ? skipIndices : []);
    let lastSkipReason = '';

    for (let i = Math.max(0, startIndex); i < totalAttempts; i += 1) {
        if (skip.has(i)) continue;
        if (jobContext.signal?.aborted || jobContext.checkFence?.()) throw makeAbortError();
        if (remainingDeadlineMs(jobContext) !== null && remainingDeadlineMs(jobContext) <= 0) {
            allErrors.push('timeout');
            break;
        }
        const candidate = resolved.candidates[i];
        const attemptNum = i + 1;
        if (!candidate.binding || candidate.unavailableReason) {
            const reason = candidate.unavailableReason || 'no_connection';
            lastDetail = failureDetail(candidate.unavailableDetail ? { kind: 'unavailable', message: candidate.unavailableDetail } : '') || lastDetail;
            allErrors.push(reason);
            attempts.push({ attempt: attemptNum, label: candidate.label, profileId: candidate.profileId, ok: false, reason });
            lastSkipReason = reason;
            continue;
        }
        jobContext.onStep?.({ step: `${module.id}:rewrite`, phase: 'revising', attempt: attemptNum, role: resolved.role });
        let reply;
        try {
            reply = await callModel(jobContext, {
                generate,
                binding: candidate.binding,
                limits: candidate.limits ?? jobContext.limits,
                messages,
                maxTokens: module.maxTokens,
                stepNamespace: stepNamespaceFor(namespace, module.id, i, tag),
            });
        } catch (error) {
            if (isAbort(error, jobContext.signal)) throw error;
            if (isOutcomeUnknown(error)) {
                allErrors.push('provider_outcome_unknown');
                attempts.push({ attempt: attemptNum, label: candidate.label, profileId: candidate.profileId, ok: false, reason: 'provider_outcome_unknown' });
                break;
            }
            const reason = isTimeoutError(error) ? 'timeout' : 'provider';
            lastDetail = thrownDetail(error) || lastDetail;
            allErrors.push(reason);
            attempts.push({ attempt: attemptNum, label: candidate.label, profileId: candidate.profileId, ok: false, reason });
            lastSkipReason = reason;
            continue;
        }
        if (reply.terminal) {
            lastDetail = reply.detail || lastDetail;
            const reason = reply.failureReason === 'deadline_expired' ? 'timeout' : reply.failureReason;
            allErrors.push(reason);
            attempts.push({ attempt: attemptNum, label: candidate.label, profileId: candidate.profileId, ok: false, reason });
            break;
        }
        if (reply.failed) {
            const reason = reply.failureReason || 'empty';
            lastDetail = reply.detail || lastDetail;
            allErrors.push(reason);
            attempts.push({ attempt: attemptNum, label: candidate.label, profileId: candidate.profileId, ok: false, reason });
            lastSkipReason = reason;
            continue;
        }
        const verdict = check(module, reply.text, ctx);
        if (verdict.ok) {
            const usedFallback = i > 0;
            const routeMeta = {
                role: resolved.role,
                attempt: attemptNum,
                totalAttempts,
                usedFallback,
                label: candidate.label,
                profileId: candidate.profileId,
                attempts: [...attempts, { attempt: attemptNum, label: candidate.label, profileId: candidate.profileId, ok: true }],
            };
            if (usedFallback && !deferNotice) {
                emitRouteNotice(jobContext, {
                    role: resolved.role,
                    step: `${module.id}:${tag}`,
                    attempt: attemptNum,
                    totalAttempts,
                    reason: lastSkipReason || 'fallback',
                    usedFallback: true,
                    elapsedMs: Date.now() - startedAt,
                    label: candidate.label,
                    profileId: candidate.profileId,
                });
            }
            return save({
                value: verdict.value,
                source: 'repair',
                model: reply.model,
                errors: [],
                advisories: verdict.advisories,
                route: routeMeta,
                ...(usedFallback && deferNotice ? {
                    pendingNotice: {
                        role: resolved.role,
                        step: `${module.id}:${tag}`,
                        attempt: attemptNum,
                        totalAttempts,
                        reason: lastSkipReason || 'fallback',
                        usedFallback: true,
                        elapsedMs: Date.now() - startedAt,
                        label: candidate.label,
                        profileId: candidate.profileId,
                    },
                } : {}),
            });
        }
        allErrors.push(...verdict.errors);
        lastDetail = failureDetail({ kind: 'unreadable', errors: verdict.errors });
        attempts.push({ attempt: attemptNum, label: candidate.label, profileId: candidate.profileId, ok: false, reason: verdict.errors[0] || 'invalid' });
        lastSkipReason = verdict.errors[0] || 'invalid';
    }

    const dedupErrors = dedupeErrors(allErrors);
    return fallback(dedupErrors.length ? dedupErrors : ['provider'], {
        role: resolved.role,
        attempt: totalAttempts,
        totalAttempts,
        usedFallback: totalAttempts > 1,
        label: '',
        profileId: null,
        attempts,
    });
}

/**
 * Runs one module as a model step across the role's bounded candidate chain.
 * Never clamps maxTokens below BK_OUTPUT_FLOOR (16,384). `think` lifts the
 * reasoning override for every candidate in the chain (builder/plan.js
 * decides it); the output budget is the same either way.
 */
export async function runBkModelStep(jobContext, {
    module,
    ctx,
    binding = null,
    route = null,
    namespace,
    generate = null,
    allowRetry = true,
    countFallback = true,
    stream = false,
    onStream = null,
    onStreamReset = null,
    think = false,
}) {
    const key = `bk-step:${namespace}:${module.id}`;
    if (jobContext.artifacts?.has(key)) return jobContext.artifacts.get(key);

    let built;
    const save = reply => {
        // A model reply built from a fitted prompt says what was left out.
        const fitted = reply.source !== 'fallback' ? trimCounts(built?.trimmed) : null;
        const artifact = fitted ? { ...reply, trimmed: fitted } : reply;
        jobContext.artifacts?.set(key, artifact);
        try {
            jobContext.onArtifact?.(key, artifact);
        } catch {
            // Best-effort checkpoint hook.
        }
        return artifact;
    };
    let lastDetail = '';
    const fallback = (errors, routeMeta = null) => {
        if (countFallback) jobContext.usage.fallbacks += 1;
        return save({
            value: module.fallback(ctx),
            source: 'fallback',
            model: null,
            errors,
            advisories: [],
            ...(lastDetail ? { detail: lastDetail } : {}),
            ...(routeMeta ? { route: routeMeta } : {}),
        });
    };

    const resolved = candidatesForStep(jobContext, module, binding, route);
    if (resolved.offline || !resolved.candidates.length || typeof generate !== 'function') {
        return save({ value: module.fallback(ctx), source: 'fallback', model: null, errors: ['no-model'], advisories: [] });
    }

    try {
        built = module.buildMessages(ctx);
    } catch (error) {
        const failure = promptBuildFailure(error);
        lastDetail = failure.detail || lastDetail;
        return fallback(failure.errors);
    }

    const startedAt = Date.now();
    const totalAttempts = resolved.candidates.length;
    const allErrors = [];
    const attempts = [];
    let lastSkipReason = '';
    // Valid prose that is only short of the chosen length gets one targeted
    // repair; if that does not land, the fuller draft is kept with its
    // shortfall instead of falling back to a template.
    let soft = null;
    const keepSoft = () => save({
        value: soft.value,
        source: soft.source,
        model: soft.model,
        errors: soft.errors,
        advisories: [...new Set([...(soft.advisories ?? []), ...soft.errors])],
        shortfall: soft.shortfall,
        ...(soft.missing?.length ? { missing: soft.missing } : {}),
        route: {
            role: resolved.role,
            attempt: soft.attemptNum,
            totalAttempts,
            usedFallback: soft.usedFallback,
            label: soft.candidate.label,
            profileId: soft.candidate.profileId,
            attempts: [...attempts, { attempt: soft.attemptNum, label: soft.candidate.label, profileId: soft.candidate.profileId, ok: true }],
        },
    });

    for (let i = 0; i < totalAttempts; i += 1) {
        if (jobContext.signal?.aborted || jobContext.checkFence?.()) throw makeAbortError();
        if (remainingDeadlineMs(jobContext) !== null && remainingDeadlineMs(jobContext) <= 0) {
            allErrors.push('timeout');
            break;
        }
        const candidate = resolved.candidates[i];
        const attemptNum = i + 1;
        const usedFallback = i > 0;

        if (!candidate.binding || candidate.unavailableReason) {
            const reason = candidate.unavailableReason || 'no_connection';
            lastDetail = failureDetail(candidate.unavailableDetail ? { kind: 'unavailable', message: candidate.unavailableDetail } : '') || lastDetail;
            allErrors.push(reason);
            attempts.push({ attempt: attemptNum, label: candidate.label, profileId: candidate.profileId, ok: false, reason });
            lastSkipReason = reason;
            continue;
        }

        jobContext.onStep?.({ step: module.id, phase: 'calling', attempt: attemptNum, role: resolved.role });
        if (i > 0) onStreamReset?.('fallback');
        let first;
        try {
            first = await callModel(jobContext, {
                generate,
                binding: candidate.binding,
                limits: candidate.limits ?? jobContext.limits,
                messages: built.messages,
                maxTokens: module.maxTokens,
                stepNamespace: stepNamespaceFor(namespace, module.id, i),
                stream,
                onStream,
                think,
            });
        } catch (error) {
            onStreamReset?.('error');
            if (isAbort(error, jobContext.signal)) throw error;
            if (isOutcomeUnknown(error)) {
                allErrors.push('provider_outcome_unknown');
                attempts.push({ attempt: attemptNum, label: candidate.label, profileId: candidate.profileId, ok: false, reason: 'provider_outcome_unknown' });
                break;
            }
            const reason = isTimeoutError(error) ? 'timeout' : 'provider';
            lastDetail = thrownDetail(error) || lastDetail;
            allErrors.push(reason);
            attempts.push({ attempt: attemptNum, label: candidate.label, profileId: candidate.profileId, ok: false, reason });
            lastSkipReason = reason;
            continue;
        }

        if (first.terminal) {
            onStreamReset?.('terminal');
            lastDetail = first.detail || lastDetail;
            const reason = first.failureReason === 'deadline_expired' ? 'timeout' : first.failureReason;
            allErrors.push(reason);
            attempts.push({ attempt: attemptNum, label: candidate.label, profileId: candidate.profileId, ok: false, reason });
            break;
        }

        if (first.failed) lastDetail = first.detail || lastDetail;
        if (first.failed && first.failureReason === 'context_too_small') {
            onStreamReset?.('context_too_small');
            allErrors.push('context_too_small');
            attempts.push({ attempt: attemptNum, label: candidate.label, profileId: candidate.profileId, ok: false, reason: 'context_too_small' });
            lastSkipReason = 'context_too_small';
            continue;
        }

        let candidateErrors = [first.failureReason || 'empty'];
        if (!first.failed) {
            const verdict = check(module, first.text, ctx);
            if (verdict.ok) {
                const routeMeta = {
                    role: resolved.role,
                    attempt: attemptNum,
                    totalAttempts,
                    usedFallback,
                    label: candidate.label,
                    profileId: candidate.profileId,
                    attempts: [...attempts, { attempt: attemptNum, label: candidate.label, profileId: candidate.profileId, ok: true }],
                };
                if (usedFallback) {
                    emitRouteNotice(jobContext, {
                        role: resolved.role,
                        step: module.id,
                        attempt: attemptNum,
                        totalAttempts,
                        reason: lastSkipReason || 'fallback',
                        usedFallback: true,
                        elapsedMs: Date.now() - startedAt,
                        label: candidate.label,
                        profileId: candidate.profileId,
                    });
                }
                return save({
                    value: verdict.value,
                    source: 'model',
                    model: first.model,
                    errors: [],
                    advisories: verdict.advisories,
                    route: routeMeta,
                });
            }
            candidateErrors = verdict.errors;
            if (verdict.soft) {
                const nextSoft = { ...verdict, model: first.model, source: 'model', attemptNum, candidate, usedFallback };
                const merged = soft && typeof module.combineSoft === 'function' ? module.combineSoft(soft, nextSoft, ctx) : null;
                if (merged?.ok) {
                    const routeMeta = {
                        attempt: attemptNum,
                        label: candidate.label,
                        profileId: candidate.profileId,
                        usedFallback,
                        model: first.model,
                        repaired: false,
                        attempts: [...attempts, { attempt: attemptNum, label: candidate.label, profileId: candidate.profileId, ok: true }],
                        ...(usedFallback ? { fallbackReason: lastSkipReason } : {}),
                    };
                    return save({
                        value: merged.value,
                        source: 'model',
                        model: first.model,
                        errors: [],
                        advisories: merged.advisories ?? [],
                        route: routeMeta,
                    });
                }
                soft = merged ? { ...nextSoft, ...merged } : fullerSoft(soft, nextSoft);
            } else lastDetail = failureDetail({ kind: 'unreadable', errors: verdict.errors });
        }

        onStreamReset?.('retry');

        if (!allowRetry && soft) return keepSoft();
        if (!allowRetry) {
            allErrors.push(...candidateErrors);
            attempts.push({ attempt: attemptNum, label: candidate.label, profileId: candidate.profileId, ok: false, reason: candidateErrors[0] || 'invalid' });
            lastSkipReason = candidateErrors[0] || 'invalid';
            continue;
        }

        if (remainingDeadlineMs(jobContext) !== null && remainingDeadlineMs(jobContext) <= 0) {
            allErrors.push(...candidateErrors, 'timeout');
            break;
        }

        jobContext.usage.repairs += 1;
        jobContext.onStep?.({ step: module.id, phase: 'retrying', attempt: attemptNum, role: resolved.role });
        const repairMessages = [
            ...withoutPrefill(built.messages),
            ...(first.text ? [{ role: 'assistant', content: withReplyPrefix(first.text, built.prefill) }] : []),
            { role: 'user', content: module.repairHint(candidateErrors, soft, first.text) },
            ...(built.prefill ? [{ role: 'assistant', content: built.prefill }] : []),
        ];
        let second;
        try {
            second = await callModel(jobContext, {
                generate,
                binding: candidate.binding,
                limits: candidate.limits ?? jobContext.limits,
                messages: repairMessages,
                maxTokens: module.maxTokens,
                stepNamespace: stepNamespaceFor(namespace, module.id, i, 'repair'),
                stream,
                onStream,
                think,
            });
        } catch (error) {
            onStreamReset?.('error');
            if (isAbort(error, jobContext.signal)) throw error;
            if (isOutcomeUnknown(error)) {
                allErrors.push(...candidateErrors, 'provider_outcome_unknown');
                attempts.push({ attempt: attemptNum, label: candidate.label, profileId: candidate.profileId, ok: false, reason: 'provider_outcome_unknown' });
                break;
            }
            if (soft) return keepSoft();
            const reason = isTimeoutError(error) ? 'timeout' : 'provider';
            lastDetail = thrownDetail(error) || lastDetail;
            allErrors.push(...candidateErrors, reason);
            attempts.push({ attempt: attemptNum, label: candidate.label, profileId: candidate.profileId, ok: false, reason });
            lastSkipReason = reason;
            continue;
        }

        if (second.terminal) {
            onStreamReset?.('terminal');
            lastDetail = second.detail || lastDetail;
            const reason = second.failureReason === 'deadline_expired' ? 'timeout' : second.failureReason;
            allErrors.push(...candidateErrors, reason);
            attempts.push({ attempt: attemptNum, label: candidate.label, profileId: candidate.profileId, ok: false, reason });
            break;
        }

        if (!second.failed) {
            const verdict = check(module, second.text, ctx);
            if (verdict.ok) {
                const routeMeta = {
                    role: resolved.role,
                    attempt: attemptNum,
                    totalAttempts,
                    usedFallback,
                    label: candidate.label,
                    profileId: candidate.profileId,
                    attempts: [...attempts, { attempt: attemptNum, label: candidate.label, profileId: candidate.profileId, ok: true }],
                };
                if (usedFallback) {
                    emitRouteNotice(jobContext, {
                        role: resolved.role,
                        step: module.id,
                        attempt: attemptNum,
                        totalAttempts,
                        reason: lastSkipReason || 'fallback',
                        usedFallback: true,
                        elapsedMs: Date.now() - startedAt,
                        label: candidate.label,
                        profileId: candidate.profileId,
                    });
                }
                return save({
                    value: verdict.value,
                    source: 'repair',
                    model: second.model,
                    errors: candidateErrors,
                    advisories: verdict.advisories,
                    route: routeMeta,
                });
            }
            candidateErrors = [...new Set([...candidateErrors, ...verdict.errors])];
            if (verdict.soft) {
                const nextSoft = { ...verdict, model: second.model, source: 'repair', attemptNum, candidate, usedFallback };
                const merged = soft && typeof module.combineSoft === 'function' ? module.combineSoft(soft, nextSoft, ctx) : null;
                if (merged?.ok) {
                    const routeMeta = {
                        attempt: attemptNum,
                        label: candidate.label,
                        profileId: candidate.profileId,
                        usedFallback,
                        model: second.model,
                        repaired: true,
                        attempts: [...attempts, { attempt: attemptNum, label: candidate.label, profileId: candidate.profileId, ok: true, repaired: true }],
                        ...(usedFallback ? { fallbackReason: lastSkipReason } : {}),
                    };
                    return save({
                        value: merged.value,
                        source: 'repair',
                        model: second.model,
                        errors: candidateErrors,
                        advisories: merged.advisories ?? [],
                        route: routeMeta,
                    });
                }
                soft = merged ? { ...nextSoft, ...merged } : fullerSoft(soft, nextSoft);
            } else lastDetail = failureDetail({ kind: 'unreadable', errors: verdict.errors });
        } else {
            lastDetail = second.detail || lastDetail;
            if (second.failureReason === 'context_too_small') candidateErrors = [...new Set([...candidateErrors, 'context_too_small'])];
        }

        if (soft) return keepSoft();
        onStreamReset?.('retry');
        allErrors.push(...candidateErrors);
        attempts.push({ attempt: attemptNum, label: candidate.label, profileId: candidate.profileId, ok: false, reason: candidateErrors[0] || 'invalid' });
        lastSkipReason = candidateErrors[0] || 'invalid';
    }

    if (soft) return keepSoft();
    onStreamReset?.('fallback');

    const dedupErrors = [...new Set(allErrors)];
    if (totalAttempts > 1) {
        emitRouteNotice(jobContext, {
            role: resolved.role,
            step: module.id,
            attempt: totalAttempts,
            totalAttempts,
            reason: lastSkipReason || fallbackReason(dedupErrors),
            usedFallback: true,
            elapsedMs: Date.now() - startedAt,
            label: '',
            profileId: null,
        });
    }
    return fallback(dedupErrors.length ? dedupErrors : ['provider'], {
        role: resolved.role,
        attempt: totalAttempts,
        totalAttempts,
        usedFallback: totalAttempts > 1,
        label: '',
        profileId: null,
        attempts,
    });
}
