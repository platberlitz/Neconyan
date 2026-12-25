import { getCharacterChatName } from '../character-names.js';
import { roleplayAccountStamp, roleplayError, roleplayHash, withRoleplayAccount } from '../roleplay-store.js';
import { getCreatorDraft, requireCreatorDraft } from './store.js';
import { acceptJob, getJob, listJobs, releaseJob, requestCancellation } from '../jobs/store.js';
import { abortJob, noteOwner, registerHandler } from '../jobs/runner.js';
import { readArtifact, writeArtifact } from '../jobs/artifacts.js';
import { captureGenerationBinding, resolveGenerationProfile } from '../generation/profiles.js';
import { runChatProfile } from '../generation/service.js';
import { scratchpadMacroEnvironment } from '../scratchpad/macros.js';
import { creatorConnection, creatorConnectionError } from '../../public/scripts/creator/connection.js';
import { creatorPrefill, joinCreatorPrefill } from '../../public/scripts/creator/prefill.js';
import { markAssistantPrefill, assistantPrefillWasSkipped } from '../../public/scripts/assistant-prefill.js';
import { assertCreatorReplyNotRefused } from '../../public/scripts/creator/refusal.js';
import { isGenerationLengthFinish } from '../../public/scripts/generation-request-controls.js';
import { creatorStepMessages, mergeCreatorFieldRevision, mergeCreatorStep, reviseCreatorConversion } from '../../public/scripts/creator/conversion.js';
import { creatorQuestionMessages, mergeCreatorQuestions } from '../../public/scripts/creator/questions.js';
import { creatorAgentMessages, creatorAgentStepInput, finishCreatorAgentStep } from '../../public/scripts/creator/agent-processing.js';
import { applyCreatorLorePull, applyCreatorPlanLore, applyCreatorPlanWeb, creatorIndexedUids, creatorLoreLookupSignature, creatorLoreNeedsLookup, creatorLoreSource, creatorPlanNeedsLookup, creatorPlanWeb, creatorRequestLorebooks, runCreatorLoreLookup } from '../../public/scripts/creator/lore-context.js';
import { creatorWebMessages } from '../../public/scripts/creator/web-search.js';
import { loadCreatorReferenceBooks } from './lore.js';
import { creatorWebMaterial, creatorWebPlan, resolveCreatorWebSearch } from './web-search.js';
import { uiText } from '../../public/scripts/ui-text.js';

export const CREATOR_JOB_TYPE = 'creator.reply';
const fail = message => roleplayError('CREATOR_GENERATION', message, 409);
const terminal = job => ['completed', 'failed', 'cancelled', 'interrupted', 'conflict'].includes(job.state);
const LORE_LOOKUP_ARTIFACT = 'creator-lore-lookup';

/** Reference lore and web search travel as small descriptions; the books themselves are read from disk when the job runs. */
function creatorAugmentInput(lore, web) {
    if (lore !== null && lore !== undefined && (typeof lore !== 'object' || Array.isArray(lore) || typeof lore.focus !== 'string' || lore.focus.length > 6000
        || !Array.isArray(lore.skipBooks) || lore.skipBooks.some(id => typeof id !== 'string' || id.length > 200))) throw fail('The writing request is invalid.');
    if (web !== null && web !== undefined && (typeof web !== 'object' || Array.isArray(web) || typeof web.text !== 'string' || web.text.length > 6000
        || !Array.isArray(web.brief) || web.brief.length > 12 || web.brief.some(line => typeof line?.role !== 'string' || typeof line?.text !== 'string' || line.text.length > 4000))) throw fail('The writing request is invalid.');
    return { lore: lore ? { focus: lore.focus, skipBooks: lore.skipBooks } : null, web: web ? { text: web.text, brief: web.brief.map(line => ({ role: line.role, text: line.text })) } : null };
}

/**
 * Writing only reads the character text, settings and answers, so lorebooks, the imported card and
 * undo history stay on disk. Lore recovery keeps the one book its saved reply is checked against.
 */
const GENERATION_OMITTED = new Set(['history', 'future', 'media', 'selectedMedia', 'journal', 'proposals', 'books', 'source', 'card']);

export function creatorGenerationSource(draft, recovery = null) {
    const rest = Object.fromEntries(Object.entries(draft).filter(([key]) => !GENERATION_OMITTED.has(key)));
    const data = Object.fromEntries(Object.entries(draft.card.data ?? {}).filter(([key]) => key !== 'character_book'));
    const target = recovery?.kind === 'lore' ? draft.books.find(book => book.id === recovery.bookId) : null;
    const books = target ? [Object.fromEntries(Object.entries(target).filter(([key]) => key !== 'original'))] : [];
    return structuredClone({ ...rest, card: { ...draft.card, data }, source: { avatar: draft.source?.avatar ?? null }, books, proposals: [], history: [], future: [], media: [] });
}

function connectionFor(draft, agent) {
    const connection = { ...draft.writing?.connection };
    if (Number.isSafeInteger(agent?.maxTokens) && agent.maxTokens > 0) connection.maxTokens = agent.maxTokens;
    if (agent?.connectionProfile) Object.assign(connection, { profile: agent.connectionProfile, fallbacks: agent.connectionFallbacks ?? [] });
    return connection;
}

/** Freeze private authoring work before releasing it to the shared job runner. */
export function acceptCreatorGeneration(base, body) {
    const account = roleplayAccountStamp(base);
    return withRoleplayAccount(base, account, lease => {
        const augment = creatorAugmentInput(body.lore, body.web);
        const requestHash = roleplayHash({ id: body.id ?? null, expectedRevision: body.expectedRevision ?? null, proposalId: body.proposalId ?? null, reviseField: body.reviseField ?? null, messages: body.messages ?? null, connection: body.connection ?? null, recovery: body.recovery ?? null, lore: augment.lore, web: augment.web });
        const prior = listJobs(base.directories, { owner: base.owner, includeDismissed: true }).find(job => job.submissionKey === body.submissionKey);
        if (prior) {
            if (prior.type !== CREATOR_JOB_TYPE || prior.intent.requestHash !== requestHash) throw fail('This request identity belongs to different work.');
            return { job: prior };
        }
        // A request the author already cancelled is only winding down, so it does not block a fresh one.
        if (listJobs(base.directories, { owner: base.owner }).some(job => job.type === CREATOR_JOB_TYPE && job.intent.draftId === body.id && !terminal(job) && !job.cancellation?.requested)) throw fail(uiText('This draft already has a server request. Open Server requests to check it before starting another.'));
        const saved = getCreatorDraft(lease, body.id);
        if (saved.revision !== body.expectedRevision) throw fail(uiText('Save the current draft before asking the server to write.'));
        // Authoring history, images and lorebooks never enter the generation snapshot.
        const draft = creatorGenerationSource(saved.draft, body.recovery);
        const found = body.proposalId ? saved.draft.proposals.find(item => item.id === body.proposalId) : null;
        const proposal = found ? structuredClone(found) : null;
        if (body.proposalId && (!proposal?.plan || !Array.isArray(proposal.plan.steps) || proposal.plan.steps.length > 500)) throw fail('Choose an unfinished writing proposal.');
        if (body.reviseField && !proposal?.changes.some(change => change.field === body.reviseField)) throw fail('Choose a proposed field to regenerate.');
        if (!proposal && (!Array.isArray(body.messages) || !body.messages.length || body.messages.length > 100 || body.messages.some(message => !['system', 'user', 'assistant'].includes(message.role) || typeof message.content !== 'string'))) throw fail('The writing request is invalid.');
        const connection = body.connection ?? connectionFor(draft);
        const connections = proposal && !body.reviseField ? proposal.plan.phase === 'questions' ? [connection]
            : proposal.plan.steps.slice(proposal.plan.next).filter(step => !step.agent || step.agent.prompt?.trim()).map(step => connectionFor(draft, step.agent)) : [connection];
        const bindings = Object.create(null);
        for (const connection of connections) {
            const { profiles } = creatorConnection({ writing: { connection } });
            for (const profile of profiles) if (!Object.hasOwn(bindings, profile)) bindings[profile] = captureGenerationBinding(base.directories, profile ? { kind: 'profile', profileId: profile } : { kind: 'active' }, body.acknowledgement);
        }
        if (body.recovery && !['field', 'interview', 'lore'].includes(body.recovery.kind)) throw fail('The saved result type is invalid.');
        const input = { account, draftId: draft.id, revision: saved.revision, draft, proposal, reviseField: body.reviseField, messages: body.messages, connection, bindings, recovery: body.recovery, lore: augment.lore, web: augment.web };
        if (Buffer.byteLength(JSON.stringify(input)) > 8 * 1024 * 1024) throw fail(uiText('This writing request is too large. Split it into smaller requests.'));
        const { job } = acceptJob(base.directories, { owner: base.owner, type: CREATOR_JOB_TYPE, submissionKey: body.submissionKey,
            intent: { draftId: draft.id, requestHash }, target: { kind: 'creator', id: draft.id }, paused: true,
            label: `Catelier: ${proposal?.label || 'writing request'}`, credentialRef: bindings });
        writeArtifact(base.directories, job.id, 'creator-input', input);
        releaseJob(base.directories, job.id);
        noteOwner(base.owner);
        return { job: getJob(base.directories, job.id) };
    });
}

export function creatorGenerationStatus(base, { id, jobId, cancel = false }) {
    const jobs = listJobs(base.directories, { owner: base.owner }).filter(job => job.type === CREATOR_JOB_TYPE && job.intent.draftId === id);
    if (!jobId) return { jobs };
    let job = jobs.find(item => item.id === jobId);
    if (!job) throw fail('This writing request is unavailable in this draft.');
    if (cancel && !terminal(job)) { requestCancellation(base.directories, jobId); abortJob(jobId); job = getJob(base.directories, jobId); }
    return { job, result: readArtifact(base.directories, jobId, 'result') ?? null, preview: readArtifact(base.directories, jobId, 'creator-preview') ?? null };
}

/** Results stay separate from editable drafts, so another device cannot be overwritten. */
export async function runCreatorGeneration(context, { generate = runChatProfile, searchFetch } = {}) {
    const { directories, job, signal } = context;
    const input = readArtifact(directories, job.id, 'creator-input');
    if (!input) throw fail(uiText('The saved writing request is incomplete. Start a new request.'));
    const base = { directories, owner: job.owner };
    const check = () => {
        signal.throwIfAborted();
        withRoleplayAccount(base, input.account, lease => requireCreatorDraft(lease, input.draftId ?? input.draft.id));
    };
    const reply = async (messages, connection, namespace) => {
        const { profiles, maxTokens } = creatorConnection({ writing: { connection } });
        const failures = [];
        for (const profile of profiles) {
            check();
            try {
                const binding = input.bindings[profile];
                const material = resolveGenerationProfile(directories, binding);
                const prefill = creatorPrefill(connection, material.profile?.model || material.active?.model_novel);
                const prompt = structuredClone(messages);
                const chat = !binding.backend || binding.backend === 'chat';
                // Neconyan: a marked assistant message is a prefill; the server drops it when the model cannot accept one.
                if (prefill.text && (chat || binding.kind !== 'active')) prompt.push(markAssistantPrefill({ role: 'assistant', content: prefill.text, ...(prefill.partial ? { partial: true } : {}) }));
                const names = { user: 'Interviewer', char: getCharacterChatName(input.draft.card) || 'Character' };
                let previewAt = 0;
                let previewText = '';
                let prefillSkipped = false;
                const preview = value => {
                    writeArtifact(directories, job.id, 'creator-preview', { text: prefillSkipped ? value.text || '' : joinCreatorPrefill(value.text || '', prefill), reasoning: value.reasoning || '' }, { durable: false });
                    previewAt = Date.now();
                    previewText = value.text || '';
                };
                preview({});
                previewAt = 0;
                const result = await generate({ context: { directories }, binding, messages: prompt, maxTokens, signal, jobContext: context,
                    macroEnvironment: scratchpadMacroEnvironment(names, prompt), userName: names.user, characterName: names.char,
                    preparedMessages: chat, stepNamespace: `${namespace}:${profile}`, stream: connection.stream === true,
                    rawOptions: binding.kind === 'active' ? { trimNames: false, cacheScope: 'auxiliary', ...(!chat ? { prefill: prefill.text } : {}) } : { includePreset: false, includeInstruct: false },
                    beforeDispatch: check,
                    onStream: value => { prefillSkipped ||= Boolean(value.assistant_prefill_skipped); if (Date.now() - previewAt >= 250 || !previewAt || (!previewText && value.text)) preview(value); },
                });
                check();
                if (result.outcome || isGenerationLengthFinish(result.response)) throw fail(uiText('The model did not return a complete reply. Try a smaller request.'));
                if (!result.text?.trim()) throw fail(uiText('The model returned no text.'));
                // Decided before the preview, so the skipped prefill never shows as part of the reply.
                prefillSkipped ||= assistantPrefillWasSkipped(result.response);
                preview(result);
                const text = prefillSkipped ? result.text : joinCreatorPrefill(result.text, prefill);
                assertCreatorReplyNotRefused(text, messages);
                return text;
            } catch (error) {
                check();
                // Uncertain paid calls must not be silently replayed on another connection.
                if (getJob(directories, job.id)?.recoverability === 'unknown-outcome') throw error;
                failures.push(`${profile || 'Current connection'}: ${creatorConnectionError(error)}`);
            }
        }
        throw fail(failures.join('\n'));
    };
    const names = { user: 'Interviewer', char: getCharacterChatName(input.draft.card) || 'Character' };
    const reference = () => withRoleplayAccount(base, input.account, lease => loadCreatorReferenceBooks(lease, input.draft)).books;
    /**
     * Large lorebooks travel as an index. The entries the model asks for are pulled in a bounded paid step whose
     * result is saved as a job artifact, so a restarted job never repeats that work. Web search follows the same rule.
     */
    const augment = async (messages, { lore = null, web = null, stage = false } = {}) => {
        const outcome = { messages, pulled: [], lookedUp: false, web: null };
        if (lore) {
            const lorebooks = creatorRequestLorebooks(messages);
            if (creatorLoreNeedsLookup(lorebooks)) {
                const signature = creatorLoreLookupSignature({ focus: lore.focus, lorebooks });
                let saved = readArtifact(directories, job.id, LORE_LOOKUP_ARTIFACT);
                if (saved?.signature !== signature) {
                    if (stage) await context.progress({ stage: 'Checking lorebooks…' });
                    const source = creatorLoreSource(input.draft, reference(), { skipBooks: lore.skipBooks, uids: creatorIndexedUids(lorebooks) });
                    saved = { signature, pulled: await runCreatorLoreLookup({ focus: lore.focus, lorebooks, source, ask: prompt => reply(prompt, input.connection, 'lore-lookup') }) };
                    writeArtifact(directories, job.id, LORE_LOOKUP_ARTIFACT, saved);
                }
                outcome.lookedUp = true;
                outcome.pulled = saved.pulled;
                outcome.messages = applyCreatorLorePull(messages, saved.pulled);
            }
        }
        if (web) {
            let material = web.cached ?? null;
            if (!material) {
                try {
                    const { plan } = withRoleplayAccount(base, input.account, lease => creatorWebPlan(lease, web));
                    const { profiles } = creatorConnection({ writing: { connection: input.connection } });
                    const binding = input.bindings[profiles[0]];
                    const found = await resolveCreatorWebSearch(context, { plan, generate, binding, names, searchFetch });
                    material = creatorWebMaterial(plan, found);
                } catch (error) {
                    signal.throwIfAborted();
                    if (error?.code === 'PROVIDER_OUTCOME_UNKNOWN' || getJob(directories, job.id)?.cancellation?.requested) throw error;
                    // A failed search never stops the reply; the model is told nothing was found.
                    material = { prompt: null, acknowledgement: null, metadata: { error: String(error?.message || 'the search service did not answer').slice(0, 300) } };
                }
            }
            if (material?.prompt) outcome.messages = creatorWebMessages(outcome.messages, material);
            outcome.web = material;
        }
        return outcome;
    };
    check();
    let result = readArtifact(directories, job.id, 'result');
    if (result?.complete) return { draftId: input.draft.id };
    if (!input.proposal) {
        const prepared = await augment(input.messages, { lore: input.lore, web: input.web, stage: true });
        result = { text: await reply(prepared.messages, input.connection, 'reply'), complete: true, recovery: input.recovery, source: input.draft,
            ...(prepared.web ? { webSearch: prepared.web } : {}), ...(prepared.pulled.length ? { loreLookup: { pulled: prepared.pulled } } : {}) };
        writeArtifact(directories, job.id, 'result', result);
        return { draftId: input.draft.id };
    }
    let proposal = result?.workingProposal ?? result?.proposal ?? (input.reviseField
        ? reviseCreatorConversion(input.draft, input.proposal, { field: input.reviseField, note: input.proposal.fieldNotes?.[input.reviseField] ?? '', regenerate: true })
        : structuredClone(input.proposal));
    const save = complete => {
        const review = input.reviseField ? mergeCreatorFieldRevision(input.proposal, proposal, input.reviseField) : proposal;
        writeArtifact(directories, job.id, 'result', { proposal: review, before: input.proposal, complete, ...(input.reviseField ? { workingProposal: proposal, reviseField: input.reviseField } : {}) });
    };
    while (proposal.plan.phase !== 'answers' && proposal.plan.next < proposal.plan.steps.length) {
        check();
        const step = proposal.plan.steps[proposal.plan.next];
        await context.progress({ stage: proposal.plan.phase === 'questions' ? 'Asking questions' : step.label, completed: proposal.plan.next, total: proposal.plan.steps.length });
        const stepMessages = () => proposal.plan.phase === 'questions' ? creatorQuestionMessages(proposal)
            : step.agent ? creatorAgentMessages(proposal) : creatorStepMessages(input.draft, proposal);
        const lore = creatorPlanNeedsLookup(proposal.plan) ? { focus: proposal.plan.lore.focus ?? '', skipBooks: [] } : null;
        const web = input.draft.webSearch === true ? creatorPlanWeb(proposal) : null;
        // The lookup only needs the index, which the first build already carries; the real step is rebuilt with the pulled entries.
        const prepared = await augment(stepMessages(), { lore, web, stage: true });
        if (prepared.lookedUp) proposal = applyCreatorPlanLore(proposal, prepared.pulled);
        if (prepared.web && !web?.cached) proposal = applyCreatorPlanWeb(proposal, prepared.web);
        if (prepared.lookedUp || (prepared.web && !web?.cached)) {
            save(false);
            await context.progress({ stage: proposal.plan.phase === 'questions' ? 'Asking questions' : step.label, completed: proposal.plan.next, total: proposal.plan.steps.length });
        }
        const messages = prepared.pulled.length ? creatorWebMessages(stepMessages(), prepared.web ?? undefined) : prepared.messages;
        if (proposal.plan.phase === 'questions') proposal = mergeCreatorQuestions(proposal, await reply(messages, input.connection, 'questions'));
        else {
            let output;
            if (step.agent) {
                const text = step.agent.prompt?.trim() ? await reply(messages, connectionFor(input.draft, step.agent), `step:${proposal.plan.next}`) : creatorAgentStepInput(proposal);
                output = finishCreatorAgentStep(proposal, text);
            } else output = await reply(messages, input.connection, `step:${proposal.plan.next}`);
            proposal = mergeCreatorStep(input.draft, proposal, output);
        }
        save(false);
    }
    save(true);
    return { draftId: input.draft.id };
}

export function registerCreatorJobs({ generate = runChatProfile, searchFetch } = {}) {
    registerHandler(CREATOR_JOB_TYPE, context => runCreatorGeneration(context, { generate, searchFetch }));
}

registerCreatorJobs();
