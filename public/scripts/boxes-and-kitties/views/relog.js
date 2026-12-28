import { button, clear, h, icon, sectionTitle } from '../ui.js';
import { translate } from '../translate.js';
import { tray } from '../components/tray.js';
import { beatsForOpening, beatsForTurn } from '../shared/beats.js';
import { partyChatBeats } from '../shared/party-chat-beats.js';
import { compactBeat, webCitations } from './story-scroll.js';

function paragraphs(text) {
    return String(text ?? '')
        .split(/\n{2,}/)
        .map(part => part.trim())
        .filter(Boolean)
        .map(part => h('p', { text: part }));
}

function lockReasonFor(view) {
    const state = view?.state ?? {};
    const summary = view?.storySummary ?? {};
    if (state.status && state.status !== 'active') {
        return 'This story has ended. Its Story so far is locked.';
    }
    if (state.pending || view?.storyteller?.openingPending) {
        return 'Wait for the current turn to finish before writing a Story so far with AI.';
    }
    const hasStory = Boolean(
        beatsForOpening(view).length
        || (Array.isArray(state.turns) && state.turns.length)
        || summary.text,
    );
    if (!hasStory) {
        return 'Play the opening first: there is no story to summarise yet.';
    }
    if (summary.writing) {
        return 'A Story so far is already being written.';
    }
    if (summary.available === false) {
        if (summary.reason === 'offline_mode') {
            return 'Offline preview is on. Turn it off in Storyteller settings to write a Story so far with AI.';
        }
        return 'No Storyteller model is connected. Pick one in Connections to write a Story so far with AI.';
    }
    return '';
}

export function openRelog({
    api = null,
    say = () => {},
    view,
    getView = null,
    names,
    kittyless = false,
    trigger = null,
    root = null,
    older = null,
    onDraftSummary = null,
    onAcceptSummary = null,
    onViewUpdate = null,
    onModelsSaved = null,
} = {}) {
    const host = root || document.getElementById('bk-root') || document.body;
    const existing = host.querySelector('dialog.bk-relog');
    if (existing) existing.remove();

    let currentView = view;
    const liveView = () => (typeof getView === 'function' ? (getView() || currentView) : currentView);

    const beat = compactBeat(kittyless);
    const section = (cls, dataset, children) => h(cls === 'bk-opening' ? 'section' : 'article', { class: `bk-relog-section ${cls}`, dataset, 'data-i18n-ignore': 'true' }, children.filter(Boolean));
    const turnSection = turn => section('bk-entry', { turn: String(turn.n) }, [tray(turn, names, { open: true }), ...beatsForTurn(turn, currentView).map(beat), webCitations(turn.webSources)]);

    const body = h('div', { class: 'bk-relog-body' });

    const summaryCard = onDraftSummary ? h('section', { class: 'bk-relog-summary', 'aria-label': 'Story summary' }) : null;
    let writing = false;
    let saving = false;
    let draft = null;
    let feedback = '';
    let stopController = null;
    let closed = false;

    function renderSummaryCard() {
        if (!summaryCard) return;
        clear(summaryCard);
        const target = liveView();
        const summary = target?.storySummary ?? {};
        const hasModelSummary = summary.source === 'model' && Boolean(String(summary.text ?? '').trim());
        const through = Number(summary.throughTurn) || 0;
        const lockReason = lockReasonFor(target);

        const badge = hasModelSummary
            ? h('span', { class: 'bk-badge', text: through > 0 ? `Through turn ${through}` : 'Through the opening' })
            : null;
        summaryCard.append(h('div', { class: 'bk-relog-summary-head' }, [
            sectionTitle('Summary for the storyteller'),
            badge,
        ].filter(Boolean)));

        if (hasModelSummary) {
            summaryCard.append(h('p', {
                class: 'bk-quiet bk-relog-summary-note',
                text: through > 0
                    ? `Written with AI through turn ${through}. Later turns are added automatically.`
                    : 'Written with AI through the opening. Later turns are added automatically.',
            }));
            summaryCard.append(h('div', { class: 'bk-relog-summary-text', 'data-i18n-ignore': 'true' }, paragraphs(summary.text)));
        } else {
            summaryCard.append(h('p', {
                class: 'bk-quiet bk-relog-summary-note',
                text: 'Automatic summary is on. No extra model calls are made unless you ask.',
            }));
        }

        if (writing) {
            summaryCard.append(h('div', { class: 'bk-working bk-working-compact', role: 'status', 'aria-live': 'polite' }, [
                h('div', { class: 'bk-working-row' }, [
                    h('div', { class: 'bk-working-copy' }, [
                        h('span', { class: 'bk-working-label', text: 'Writing Story so far with AI' }),
                        h('p', { class: 'bk-working-detail', text: 'Reading played turns and revealed facts. Your current Story so far is unchanged until you accept.' }),
                    ]),
                    h('span', { class: 'bk-working-dots', 'aria-hidden': 'true' }, [
                        h('span', { class: 'bk-working-dot' }),
                        h('span', { class: 'bk-working-dot' }),
                        h('span', { class: 'bk-working-dot' }),
                    ]),
                ]),
                h('div', { class: 'bk-working-actions' }, [
                    button('Stop', {
                        variant: 'menu',
                        iconName: 'fa-stop',
                        className: 'bk-relog-ai-stop',
                        onclick: () => stopController?.abort(),
                    }),
                ]),
            ]));
        } else if (draft) {
            const draftLabel = draft.throughTurn > 0
                ? `Draft summary through turn ${draft.throughTurn}`
                : 'Draft summary through the opening';
            summaryCard.append(h('p', { class: 'bk-relog-summary-note', text: draftLabel }));
            summaryCard.append(h('div', { class: 'bk-relog-summary-draft', 'data-i18n-ignore': 'true' }, paragraphs(draft.text)));
            summaryCard.append(h('p', {
                class: 'bk-quiet bk-relog-summary-note',
                text: 'Accept replaces the Story so far sent to the storyteller. Your turns and outcomes do not change.',
            }));
            summaryCard.append(h('div', { class: 'bk-relog-summary-actions', dataset: { bkPair: '' } }, [
                button(saving ? 'Saving...' : 'Accept summary', {
                    variant: 'primary',
                    iconName: 'fa-check',
                    className: 'bk-relog-ai-accept',
                    disabled: saving,
                    onclick: () => void acceptDraft(),
                }),
                button('Discard', {
                    iconName: 'fa-xmark',
                    className: 'bk-relog-ai-discard',
                    dataset: { bkPeer: 'true' },
                    disabled: saving,
                    onclick: () => {
                        draft = null;
                        feedback = 'Draft discarded. Your Story so far is unchanged.';
                        renderSummaryCard();
                    },
                }),
            ]));
        } else {
            const isDedicated = Boolean(summary.dedicated);
            const roleWord = isDedicated ? 'dedicated Story so far model' : 'Storyteller model';
            const callInfo = lockReason || (summary.modelLabel
                ? `Uses your ${roleWord} (${summary.modelLabel}) in one extra call and sends the played story so far. Your model provider may charge for this call. You review the draft before anything changes.`
                : `Uses your ${roleWord} in one extra call and sends the played story so far. Your model provider may charge for this call. You review the draft before anything changes.`);
            summaryCard.append(h('p', { class: 'bk-quiet bk-relog-summary-note', text: callInfo }));
            summaryCard.append(h('p', {
                class: 'bk-quiet bk-relog-summary-note',
                dataset: { bkRelogModelNote: 'true' },
                text: isDedicated
                    ? 'Story so far uses its own profile across your whole account. You can change it or its backups in Models & profiles.'
                    : 'Story so far uses your Storyteller model by default across your whole account. You can give it its own profile and backups in Models & profiles.',
            }));
            const writeBtn = button(hasModelSummary ? 'Rewrite with AI' : 'Write with AI', {
                variant: 'menu',
                iconName: 'fa-wand-magic-sparkles',
                className: 'bk-relog-ai-btn',
                disabled: Boolean(lockReason),
                onclick: () => void startDraft(),
            });
            const modelBtn = api && button('Change model', {
                variant: 'menu',
                iconName: 'fa-sliders',
                className: 'bk-relog-model-btn',
                onclick: async () => {
                    const m = await import('../components/models-profiles.js');
                    await m.openModelsProfiles({ api, getView, onViewUpdate, onSaved: onModelsSaved, say, returnFocus: modelBtn, focusSection: 'models' });
                    await onModelsSaved?.();
                    if (!closed) renderSummaryCard();
                },
            });
            summaryCard.append(modelBtn ? h('div', { class: 'bk-relog-summary-actions' }, [writeBtn, modelBtn]) : writeBtn);
        }

        if (feedback) {
            summaryCard.append(h('p', { class: 'bk-relog-summary-feedback', role: 'status', 'aria-live': 'polite', text: feedback }));
        }
    }

    async function startDraft() {
        if (writing || saving || !onDraftSummary) return;
        const lockReason = lockReasonFor(liveView());
        if (lockReason) {
            feedback = lockReason;
            renderSummaryCard();
            return;
        }
        writing = true;
        draft = null;
        feedback = '';
        stopController = new AbortController();
        renderSummaryCard();
        try {
            const result = await onDraftSummary(stopController.signal);
            if (closed) return;
            if (result?.draft?.text) {
                draft = {
                    text: String(result.draft.text),
                    throughTurn: Number(result.draft.throughTurn) || 0,
                    fingerprint: typeof result.draft.fingerprint === 'string' ? result.draft.fingerprint : '',
                    model: result.model || null,
                };
            } else {
                feedback = 'The Storyteller did not return a draft. Your Story so far is unchanged.';
            }
        } catch (error) {
            if (closed) return;
            if (stopController?.signal?.aborted || error?.code === 'generation_stopped' || error?.code === 'cancelled' || error?.code === 'stopped') {
                feedback = 'Stopped. Your Story so far is unchanged.';
            } else if (error?.code === 'summary_failed' || error?.code === 'provider_timeout' || error?.code === 'model_error') {
                feedback = 'Could not write a Story so far. Your Story so far is unchanged.';
            } else {
                feedback = error?.message || 'Could not write a Story so far. Your Story so far is unchanged.';
            }
        } finally {
            writing = false;
            stopController = null;
            if (!closed) renderSummaryCard();
        }
    }

    async function acceptDraft() {
        if (!draft || saving || !onAcceptSummary) return;
        saving = true;
        feedback = '';
        renderSummaryCard();
        try {
            const updated = await onAcceptSummary({
                text: draft.text,
                throughTurn: draft.throughTurn,
                ...(draft.fingerprint ? { fingerprint: draft.fingerprint } : {}),
            });
            if (closed) return;
            if (updated?.state) {
                currentView = updated;
                onViewUpdate?.(updated);
            }
            draft = null;
            feedback = 'Story so far updated.';
        } catch (error) {
            if (closed) return;
            feedback = error?.message || 'Could not save the summary. Your Story so far is unchanged.';
            if (error?.code === 'summary_stale') draft = null;
        } finally {
            saving = false;
            if (!closed) renderSummaryCard();
        }
    }

    if (summaryCard) {
        renderSummaryCard();
        body.append(summaryCard);
    }

    const openingBeats = beatsForOpening(currentView);
    if (openingBeats.length) {
        body.append(section('bk-opening', null, [sectionTitle('Opening'), ...openingBeats.map(beat), webCitations(currentView?.state?.opening?.webSources)]));
    }

    const turns = Array.isArray(currentView?.state?.turns) ? currentView.state.turns : [];
    let first = Number(turns[0]?.n) || 0;
    const earlier = first > 1 && older ? button('Earlier turns', {
        variant: 'menu',
        iconName: 'fa-angles-up',
        className: 'bk-relog-older',
        onclick: async () => {
            earlier.disabled = true;
            const page = await older(first).catch(() => null);
            earlier.disabled = false;
            if (!page) return;
            const fresh = (page.turns || []).filter(turn => turn.n < first);
            earlier.parentNode.after(...fresh.map(turnSection));
            first = Number(fresh[0]?.n) || first;
            if (!page.more || !fresh.length || first <= 1) {
                earlier.parentNode.remove();
                closeBtn.focus({ preventScroll: true });
            }
        },
    }) : null;
    if (earlier) body.append(h('div', { class: 'bk-relog-section' }, [earlier]));
    body.append(...turns.map(turnSection));

    if (!openingBeats.length && !turns.length) {
        body.append(h('p', { class: 'bk-quiet', text: 'Nothing written yet.' }));
    }
    const party = currentView?.state?.kamige?.myParty?.log?.filter(entry => entry.status !== 'pending');
    if (party?.length) body.append(h('section', { class: 'bk-relog-section', 'aria-label': 'My party' }, [
        sectionTitle('My party'),
        ...party.flatMap(entry => partyChatBeats(entry, currentView, translate).map(beat)),
    ]));

    let dialog;
    function close() {
        if (!dialog) return;
        closed = true;
        stopController?.abort();
        if (dialog.open) dialog.close();
        dialog.remove();
        trigger?.focus?.({ preventScroll: true });
    }

    const closeBtn = button('Close', {
        variant: 'menu',
        iconName: 'fa-xmark',
        className: 'bk-relog-close',
        onclick: () => close(),
    });

    dialog = h('dialog', {
        class: 'popup bk-relog',
        'aria-label': 'Story so far',
    }, [
        h('div', { class: 'bk-relog-panel' }, [
            h('header', { class: 'bk-relog-head' }, [
                h('div', { class: 'bk-relog-title' }, [icon('fa-book-open'), sectionTitle('Story so far')]),
                closeBtn,
            ]),
            body,
        ]),
    ]);

    dialog.addEventListener('cancel', event => {
        event.preventDefault();
        close();
    });
    dialog.addEventListener('click', event => {
        if (event.target === dialog) close();
    });

    host.append(dialog);
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', 'open');
    closeBtn.focus({ preventScroll: true });
    if (openingBeats.length || turns.length) body.scrollTop = body.scrollHeight;
    return { dialog, close };
}
