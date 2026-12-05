import { appendInterviewExchange } from './interview-turns.js';
import { actionFeedback, element, button, textField } from './fields.js';
import { updateCreatorLiveReply } from './live-reply.js';
import { creatorTargetsSignature } from './formats.js';
import { acceptCreatorField } from './field-generation.js';
import { editCreatorDraft } from './model.js';
import { parseCreatorLoreProposal, acceptCreatorLoreProposal } from './lore-proposals.js';
import { stripCreatorCodeFence } from './code-fence.js';
import { mergeCreatorServerProposal } from './server-merge.js';
import { anyAbortSignal } from './abort-signals.js';
import { renderCreatorWebSources } from './web-search.js';

const finished = job => ['completed', 'failed', 'interrupted', 'cancelled', 'conflict'].includes(job.state);

export function recoverCreatorServerReply(draft, result) {
    const { source, recovery, text } = result;
    if (draft.id !== source?.id) throw new Error('Open the original draft before recovering this reply.');
    if (recovery.kind === 'field') {
        const parsed = JSON.parse(stripCreatorCodeFence(text));
        return acceptCreatorField(draft, source, recovery.target, parsed.value);
    }
    return editCreatorDraft(draft, next => {
        if (recovery.kind === 'lore') {
            const proposal = parseCreatorLoreProposal(source, recovery.bookId, text, recovery.mode, recovery.source);
            acceptCreatorLoreProposal(next, proposal);
            next.proposals.push(proposal);
        } else if (recovery.kind === 'interview') {
            if (JSON.stringify(next.interview?.turns ?? []) !== JSON.stringify(source.interview?.turns ?? [])) throw new Error('The interview changed. The saved reply is still available to copy.');
            if (!text.trim() || text.length > 100000 || (next.interview?.turns?.length ?? 0) >= 100) throw new Error('The reply or interview is too long.');
            next.interview ??= { turns: [], assistants: [] };
            appendInterviewExchange(next.interview, recovery.question, recovery.speaker, text);
        }
    });
}

export async function creatorUsesServer() {
    const { prefersServerReplies } = await import('../browser-reply-routing.js');
    return prefersServerReplies();
}

function assertServerSources(draft, proposal) {
    if ((proposal.dossierBefore !== undefined && proposal.dossierBefore !== draft.dossier)
        || (proposal.formatBefore !== undefined && proposal.formatBefore !== draft.style)
        || (proposal.targetsBefore !== undefined && proposal.targetsBefore !== creatorTargetsSignature(draft))) throw new Error('The Dossier or writing format changed. The saved server result is still available.');
}

export function importCreatorServerProposal(draft, result) {
    const index = draft.proposals.findIndex(item => item.id === result.proposal?.id);
    if (index < 0) throw new Error('This proposal changed while the server was writing. The saved server result is still available.');
    const proposal = result.proposal;
    assertServerSources(draft, proposal);
    // Results saved before field regeneration named its field can only replace an untouched proposal.
    draft.proposals[index] = mergeCreatorServerProposal(draft.proposals[index], result.before, proposal, { field: result.reviseField ?? null, exact: Boolean(result.workingProposal && !result.reviseField) });
}

function holdsServerResult(current, result) {
    const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
    const written = result.proposal;
    if (same(current, written)) return true;
    if (result.reviseField) {
        const change = proposal => proposal?.changes?.find(item => item.field === result.reviseField);
        return same(change(current), change(written)) && !same(change(written), change(result.before));
    }
    const progress = proposal => ({ phase: proposal?.plan?.phase, next: proposal?.plan?.next, steps: proposal?.plan?.steps });
    return same(progress(current), progress(written)) && !same(progress(written), progress(result.before));
}

/** A result already in the draft is left as it is, and one whose proposal is gone comes back for review. */
export function recoverCreatorServerProposal(draft, result) {
    const proposal = result.proposal;
    const current = draft.proposals.find(item => item.id === proposal?.id);
    if (current && holdsServerResult(current, result)) return;
    if (current) return importCreatorServerProposal(draft, result);
    assertServerSources(draft, proposal);
    draft.proposals.push(structuredClone(proposal));
}

/** Closing the page only drops observation; Cancel explicitly stops the saved job. */
export async function requestCreatorServer(workspace, draft, request, { signal, isCurrent = () => true } = {}) {
    const { saveSettings, getActiveGenerationAcknowledgement } = await import('../../script.js');
    const current = () => {
        workspace.session.assertOwner();
        if (workspace.session.draft?.id !== draft.id || !isCurrent()) throw new Error('The source changed. The server result remains available in Server requests.');
    };
    current(); signal?.throwIfAborted();
    workspace.writes.cancelSave();
    await workspace.session.save();
    if (!await saveSettings(0, { returnResult: true })) throw new Error('Save your connection settings before starting server generation.');
    current(); signal?.throwIfAborted();
    if (request.recovery && ['card', 'dossier', 'style', 'writing', 'books', 'interview', 'locks'].some(key => JSON.stringify(draft[key]) !== JSON.stringify(workspace.session.draft[key]))) {
        throw new Error('The draft changed before the request was saved. Generate again from the current draft.');
    }
    const { job } = await workspace.session.request('generate', { id: draft.id, expectedRevision: workspace.session.revision,
        submissionKey: crypto.randomUUID(), acknowledgement: getActiveGenerationAcknowledgement(), ...request });
    workspace.serverJob = job.id;
    updateCreatorLiveReply(workspace, { draftId: draft.id, text: '', reasoning: '', status: 'Writing on the server. You can close this page and return to Server requests.' });
    try {
        while (true) {
            if (signal?.aborted) {
                await workspace.session.request('generation', { id: draft.id, jobId: job.id, cancel: true });
                throw new Error('Cancelled. Finished steps remain in Server requests.');
            }
            current();
            const state = await workspace.session.request('generation', { id: draft.id, jobId: job.id });
            current();
            if (state.preview) updateCreatorLiveReply(workspace, { ...state.preview, status: state.job.stage || 'Writing on the server…' });
            if (finished(state.job)) {
                if (state.result?.proposal) {
                    if (!workspace.edit(next => importCreatorServerProposal(next, state.result), false, { record: false })) throw new Error(workspace.message);
                    workspace.writes.cancelSave();
                    await workspace.session.save();
                }
                if (state.job.state !== 'completed') throw new Error(state.job.error?.message || 'The server request stopped. Finished work remains in Server requests.');
                // The job's web search (and a proposal's search, kept on its plan) feeds the Sources panel.
                const web = state.result?.webSearch ?? state.result?.workingProposal?.plan?.web ?? state.result?.proposal?.plan?.web ?? null;
                if (web) updateCreatorLiveReply(workspace, { webSearch: web.metadata ?? null });
                return state.result;
            }
            await new Promise(resolve => setTimeout(resolve, 1000));
        }
    } finally {
        if (workspace.serverJob === job.id) workspace.serverJob = null;
    }
}

export async function continueCreatorServerWriting(workspace, id, signal, reviseField) {
    const source = structuredClone(workspace.session.draft);
    const controller = new AbortController();
    workspace.requestController = controller;
    workspace.writingProposal = id;
    workspace.syncRequestControls();
    try {
        await requestCreatorServer(workspace, source, { proposalId: id, reviseField }, { signal: anyAbortSignal([signal, controller.signal]) });
        workspace.status('Server writing finished. Review the proposal before accepting it.');
    } finally {
        workspace.requestController = null;
        workspace.writingProposal = null;
        workspace.syncRequestControls();
        const proposal = workspace.session.draft?.id === source.id && workspace.session.draft.proposals.find(item => item.id === id);
        if (proposal) workspace.proposal(proposal);
    }
}

export function renderCreatorServerRequests(workspace, actions) {
    const panelId = `creator-server-requests-${crypto.randomUUID()}`;
    const toggle = button('Server requests', () => {
        const main = workspace.host.querySelector('.creator-content');
        const opened = main?.querySelector('[data-creator-server-requests]');
        // Closing is local, including while the list request is still running.
        if (opened) {
            opened.remove();
            toggle.setAttribute('aria-expanded', 'false');
            return;
        }
        if (!main) return;
        return workspace.run(async () => {
            const id = workspace.session.draft.id;
            const panel = element('section', 'creator-review-item');
            panel.id = panelId;
            panel.dataset.creatorServerRequests = '';
            panel.setAttribute('aria-busy', 'true');
            panel.append(element('h3', '', 'Server requests'), element('p', 'creator-muted', 'Saved writing keeps running when this page closes. Review returned proposals before accepting them.'));
            main.prepend(panel);
            toggle.setAttribute('aria-expanded', 'true');
            let jobs;
            try {
                ({ jobs } = await workspace.session.request('generation', { id }));
            } catch (error) {
                if (!panel.isConnected) return;
                panel.remove();
                toggle.setAttribute('aria-expanded', 'false');
                throw error;
            }
            if (!panel.isConnected) return;
            if (workspace.session.draft.id !== id) {
                panel.remove();
                toggle.setAttribute('aria-expanded', 'false');
                return;
            }
            panel.removeAttribute('aria-busy');
            if (!jobs.length) panel.append(element('p', 'creator-muted', 'No saved requests for this draft. Choose On the server in Where replies are written to use server generation.'));
            for (const job of [...jobs].reverse()) {
                const row = element('section', 'creator-review-item');
                // Errors from this request's actions, including a failed run, show here with Dismiss.
                const { box: rowFeedback } = actionFeedback();
                const near = { near: rowFeedback };
                row.append(element('h4', '', `${job.label}: ${job.state}`));
                const rowActions = element('div', 'creator-actions creator-actions--pair');
                rowActions.append(button('Check result', () => workspace.run(async () => {
                    const state = await workspace.session.request('generation', { id, jobId: job.id });
                    if (workspace.session.draft.id !== id || !row.isConnected) return;
                    row.querySelector('[data-creator-server-result]')?.remove();
                    const result = element('div'); result.dataset.creatorServerResult = '';
                    const failure = state.job.error?.message;
                    if (!failure) result.append(element('p', 'creator-muted', state.job.stage || state.job.state));
                    const text = state.result?.text ?? (state.result?.proposal ? JSON.stringify(state.result.proposal, null, 2) : state.preview?.text);
                    if (text) {
                        const field = textField('Saved server output', text, () => {}, { rows: 8 });
                        field.querySelector('textarea').readOnly = true;
                        result.append(field);
                    }
                    const web = state.result?.webSearch ?? state.result?.proposal?.plan?.web;
                    if (web?.metadata) result.append(renderCreatorWebSources(web.metadata));
                    if (state.result?.proposal && finished(state.job)) result.append(button('Recover proposal for review', () => workspace.run(async () => {
                        if (!workspace.edit(next => recoverCreatorServerProposal(next, state.result))) return;
                        workspace.writes.cancelSave(); await workspace.session.save();
                        const merged = workspace.session.draft.proposals.find(item => item.id === state.result.proposal.id);
                        workspace.proposal(merged ?? state.result.proposal);
                    }, near), true));
                    if (state.result?.recovery && state.result.complete) result.append(button(state.result.recovery.kind === 'field' ? 'Use saved suggestion' : 'Recover saved reply', () => workspace.run(async () => {
                        if (!workspace.change(next => recoverCreatorServerReply(next, state.result), false, { shareCreator: true })) return;
                        workspace.writes.cancelSave(); await workspace.session.save();
                        workspace.render();
                        workspace.status('Saved reply recovered. Your library has not changed.');
                    }, near), true));
                    rowFeedback.before(result);
                    if (failure) workspace.status(failure, true, false, rowFeedback);
                }, near), false, 'creator-chip-btn'));
                if (!finished(job)) rowActions.append(button('Cancel server request', () => workspace.run(async () => {
                    await workspace.session.request('generation', { id, jobId: job.id, cancel: true });
                    workspace.status('Cancellation requested. Finished work stays available.');
                }, near), false, 'creator-chip-btn'));
                row.append(rowActions, rowFeedback);
                panel.append(row);
            }
        });
    }, false, 'creator-chip-btn');
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-controls', panelId);
    actions.append(toggle);
}
