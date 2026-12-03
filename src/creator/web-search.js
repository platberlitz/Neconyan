import { getJob } from '../jobs/store.js';
import { providerStep, readArtifact, unresolvedProviderStep, writeArtifact } from '../jobs/artifacts.js';
import { roleplayError, roleplayLease } from '../roleplay-store.js';
import { resolveGenerationProfile } from '../generation/profiles.js';
import { validateActiveGenerationContext } from '../generation/service.js';
import { scratchpadMacroEnvironment } from '../scratchpad/macros.js';
import { characterToolReply } from '../scratchpad/character-tools.js';
import { MAX_WEB_SEARCH_QUERIES, MAX_WEB_SEARCH_RESULTS, webSearchQuery } from '../scratchpad/web-search-record.js';
import { MAX_RESEARCH_ROUNDS, RESEARCH_PLAN_MAX_TOKENS, mergeResearchResults, nextResearchQueries, parseResearchPlan, researchPlannerMessages } from '../scratchpad/web-research.js';
import { buildWebSearchPrompt, normaliseWebSearchResults, performWebSearch, planWebSearch, readWebSearchLocked, webSearchAcknowledgement, webSearchFailure, webSearchMetadata } from '../scratchpad/web-search.js';

const fail = message => roleplayError('CREATOR_WEB_SEARCH', message, 409);
const BRIEF_LINES = 6;
const BRIEF_LINE_CHARS = 2000;

/**
 * The search plan for a Catelier request. The instruction drives the queries; the brief (the planner's
 * short description of the card) only informs the planner, and nothing of it reaches the search service.
 * Call inside the account lease.
 */
export function creatorWebPlan(lease, { text, brief } = {}) {
    const { directories } = roleplayLease(lease).scope;
    const config = readWebSearchLocked(lease);
    const conversation = (Array.isArray(brief) ? brief : []).slice(-BRIEF_LINES)
        .map(item => ({ role: item?.role === 'assistant' ? 'assistant' : 'user', text: String(item?.text ?? '').slice(0, BRIEF_LINE_CHARS) }))
        .filter(item => item.text);
    const plan = planWebSearch(directories, config, String(text ?? ''), { history: conversation });
    return { plan, directories, configured: true };
}

/** Reads a planner reply. Missing or unreadable output ends the search, so the reply still goes out. */
export function parseCreatorWebPlan(text) {
    if (typeof text !== 'string' || !text.trim()) return { done: true, queries: [] };
    return parseResearchPlan(text) ?? { done: true, queries: [], unreadable: true };
}

/** Results a browser sends back between rounds are untrusted input: bounded, cleaned and capped again. */
export function creatorWebState(input = {}) {
    const searched = (Array.isArray(input.searched) ? input.searched : []).map(query => String(query ?? '')).filter(query => query.trim()).slice(0, MAX_WEB_SEARCH_QUERIES);
    const results = normaliseWebSearchResults(Array.isArray(input.results) ? input.results : [], MAX_WEB_SEARCH_RESULTS);
    const round = Number.isSafeInteger(input.round) && input.round >= 0 ? Math.min(input.round, MAX_RESEARCH_ROUNDS) : 0;
    return { round, searched, results };
}

/**
 * One research round, shared by the server job and the browser's round endpoint: the parsed plan picks the
 * queries, every query is searched, and the merged pool grows within the query and result caps. The first
 * round falls back to the instruction's own query when the planner gives none.
 */
export async function runCreatorWebRound(plan, state, planned, { directories, signal, fetch, step = null, allowPrivate } = {}) {
    const limit = Math.min(MAX_WEB_SEARCH_RESULTS, Math.max(1, Number(plan.results) || 5));
    const { round } = state;
    const searched = [...state.searched];
    const failures = [];
    const decision = planned && typeof planned === 'object' ? planned : { done: true, queries: [] };
    let queries = round > 0 && decision.done ? [] : nextResearchQueries(decision, searched);
    // The fallback query comes from the instruction the author typed, never from the card, dossier or lorebooks.
    if (round === 0 && !queries.length) queries = [plan.query].filter(query => webSearchQuery(query));
    if (!queries.length) return { round, queries, searched, results: state.results, failures, stop: true };
    const first = searched.length;
    searched.push(...queries);
    // A search failure is recorded as its provider step's result, so the next model step is not refused as
    // an unresolved call. Cancellation is rethrown; a crash before the result stays unknown and is never replayed.
    const search = async query => {
        try {
            return await performWebSearch({ ...plan, query, results: limit }, { directories, signal, fetch, allowPrivate });
        } catch (error) {
            if (signal?.aborted) throw error;
            return { ok: false, provider: plan.provider, query, error: webSearchFailure(error) };
        }
    };
    const outcomes = await Promise.all(queries.map((query, index) => step ? step(`web-search:${first + index}`, () => search(query)) : search(query)));
    for (const outcome of outcomes) if (!outcome?.ok) failures.push(outcome?.error || 'The web search could not be completed.');
    const results = mergeResearchResults(state.results, outcomes.map(outcome => outcome?.ok ? outcome.results : []), limit);
    // Rewording will not fix a provider that refused or failed every search.
    const everyFailed = outcomes.every(outcome => !outcome?.ok);
    return {
        round,
        queries,
        searched,
        results,
        failures,
        stop: everyFailed || decision.done === true || searched.length >= MAX_WEB_SEARCH_QUERIES || results.length >= limit,
    };
}

/** The final outcome of a search, in the shape the shared prompt builder and metadata helpers take. */
export function creatorWebResult(plan, { searched, results, failures }) {
    const queries = Array.isArray(searched) ? searched : [];
    const pool = normaliseWebSearchResults(results, MAX_WEB_SEARCH_RESULTS);
    const errors = Array.isArray(failures) ? failures : [];
    return queries.length && errors.length >= queries.length
        ? { ok: false, provider: plan.provider, query: plan.query, queries, error: errors[0] }
        : { ok: true, provider: plan.provider, query: plan.query, queries, results: pool };
}

/** The prompt pair and display metadata for a finished search. */
export function creatorWebMaterial(plan, result) {
    return { prompt: buildWebSearchPrompt(plan, result), acknowledgement: webSearchAcknowledgement(result), metadata: webSearchMetadata(plan, result) };
}

/** Ask the reply's model which queries to search next. Each round's answer is saved, so a restart repeats nothing. */
async function planCreatorWebRound(context, { plan, generate, binding, names }, state) {
    const { directories, job, signal } = context;
    const artifact = `web-search-plan:${state.round}`;
    const saved = readArtifact(directories, job.id, artifact);
    if (saved !== undefined) return saved;
    let planned;
    try {
        if (typeof generate !== 'function') throw fail('No model is available to plan the search.');
        const messages = researchPlannerMessages(plan, state);
        const environment = scratchpadMacroEnvironment(names, messages);
        const chat = !binding.backend || binding.backend === 'chat';
        const rawOptions = binding.kind === 'active' ? { trimNames: false, cacheScope: 'auxiliary' } : { includePreset: false, includeInstruct: false };
        await validateActiveGenerationContext(resolveGenerationProfile(directories, binding), environment, messages, rawOptions, { maxTokens: RESEARCH_PLAN_MAX_TOKENS, preparedMessages: chat });
        const response = await generate({ context: { directories }, binding, generationType: 'quiet', messages, maxTokens: RESEARCH_PLAN_MAX_TOKENS,
            macroEnvironment: environment, userName: names.user, characterName: names.char, groupNames: [],
            rawOptions, preparedMessages: chat, functionTools: [], stream: false,
            stepNamespace: `creator-web-search-plan:${state.round}`, jobContext: context });
        planned = parseCreatorWebPlan(characterToolReply(response, []).text);
    } catch (error) {
        // An unknown provider outcome or a stop must not turn into a fresh search plan.
        if (error?.code === 'PROVIDER_OUTCOME_UNKNOWN' || signal?.aborted || getJob(directories, job.id)?.cancellation?.requested) throw error;
        planned = { done: true, queries: [], failed: true };
    }
    writeArtifact(directories, job.id, artifact, planned);
    return planned;
}

/**
 * One search per Catelier job, with the same caps as Scratchpad: the model chooses the queries, reads what
 * came back and decides whether to search again, until it is satisfied or the round, query or result limit
 * is reached. The outcome is a job artifact, so a restart reuses it instead of paying for it again.
 */
export async function resolveCreatorWebSearch(context, { plan, generate, binding, names, searchFetch } = {}) {
    if (!plan) return null;
    const { directories, job, signal } = context;
    const saved = readArtifact(directories, job.id, 'web-search');
    if (saved !== undefined) return saved;
    const running = () => {
        signal?.throwIfAborted();
        if (getJob(directories, job.id)?.cancellation?.requested) throw fail('Stopped before it finished.');
    };
    // A crash during an earlier call leaves its outcome unknown; refuse before the planner spends another call.
    if (unresolvedProviderStep(directories, job.id, { scope: context.providerScope })) {
        throw Object.assign(new Error('The earlier request to the AI service has an unknown result, so Neconyan will not send it again automatically.'),
            { code: 'PROVIDER_OUTCOME_UNKNOWN', status: 503 });
    }
    await context.progress({ stage: 'Searching the web…' });
    const limit = Math.min(MAX_WEB_SEARCH_RESULTS, Math.max(1, Number(plan.results) || 5));
    const failures = [];
    let state = { round: 0, searched: [], results: [] };
    while (state.round < MAX_RESEARCH_ROUNDS && state.searched.length < MAX_WEB_SEARCH_QUERIES && state.results.length < limit) {
        running();
        const planned = await planCreatorWebRound(context, { plan, generate, binding, names }, state);
        const outcome = await runCreatorWebRound(plan, state, planned, { directories, signal, fetch: searchFetch, step: (name, call) => providerStep(context, name, call) });
        failures.push(...outcome.failures);
        state = { round: state.round + 1, searched: outcome.searched, results: outcome.results };
        if (outcome.stop) break;
    }
    running();
    const result = creatorWebResult(plan, { searched: state.searched, results: state.results, failures });
    writeArtifact(directories, job.id, 'web-search', result);
    return result;
}
