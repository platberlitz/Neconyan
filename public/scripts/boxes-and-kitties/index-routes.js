import { POPUP_TYPE, callGenericPopup } from '../popup.js';

const WORLD_POLL_MS = 700;

function pause(ms, signal) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, ms);
        signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(new DOMException('Aborted', 'AbortError'));
        }, { once: true });
    });
}

async function waitAndBegin(state, start, body, onProgress) {
    let view = start;
    const id = view.draft.id;
    if (!view.draft.worldReady) {
        view = await state.api.requestWorld(id, { revision: view.draft.revision });
        let missing = 0;
        while (!view.draft.worldReady) {
            onProgress?.(view.job?.progress || null);
            if (view.draft.worldFailed) {
                throw new Error(view.draft.worldFailed.detail || 'The world could not be written. Try again.');
            }
            missing = view.job && view.job.status !== 'done' && view.job.status !== 'failed' ? 0 : missing + 1;
            if (missing > 3) throw new Error('The world could not be written. Try again.');
            await pause(WORLD_POLL_MS, state.signal);
            view = await state.api.draft(id).catch(error => (error?.status ? Promise.reject(error) : view));
        }
    }
    onProgress?.({ stage: 'done' });
    return state.api.beginDraft(id, { revision: view.draft.revision, ...body });
}

export async function runSaveCampaignAction(ctx, state, view, trigger) {
    if (state.busy || !view?.id) return { saved: false, error: null };
    ctx.setBusy(state, true);
    try {
        const { confirmSaveOnce } = await import('./components/save-load-dialog.js');
        if (!ctx.isCurrentSession(state)) return { saved: false, error: null };
        const outcome = await confirmSaveOnce({
            api: state.api,
            campaignId: view.id,
            seq: view.state?.seq ?? 0,
            revision: view.save?.revision ?? 0,
            turn: view.state?.turn ?? 0,
            act: view.state?.act ?? 1,
            trigger,
        });
        return await failed(ctx, 'save', outcome);
    } finally {
        ctx.setBusy(state, false);
    }
}

async function failed(ctx, label, outcome) {
    if (outcome.error) {
        console.error(`Boxes & Kitties ${label}:`, outcome.error);
        await callGenericPopup(ctx.messageFor(outcome.error), POPUP_TYPE.TEXT, '', { okButton: 'OK' });
    }
    return outcome;
}

export async function runLoadSaveAction(ctx, state, info, trigger) {
    if (state.busy || !info?.id) return { loaded: false, error: null };
    ctx.setBusy(state, true);
    try {
        const [{ confirmLoadSave }, overview, save] = await Promise.all([
            import('./components/save-load-dialog.js'),
            state.api.overview().catch(() => null),
            state.api.campaignSave(info.id).catch(() => null),
        ]);
        if (!ctx.isCurrentSession(state)) return { loaded: false, error: null };
        const activeCampaigns = Array.isArray(overview?.active) ? overview.active : [];
        const maxActive = overview?.limits?.maxActiveCampaigns ?? 12;
        const outcome = await confirmLoadSave({
            api: state.api,
            campaignId: info.id,
            title: info.title || 'Untitled',
            save: save || info.save || {},
            isEnded: Boolean(info.isEnded),
            tier: info.tier || '',
            isIroncat: info.tier === 'ironcat',
            kittyless: ctx.isKittyless(),
            activeCampaigns,
            maxActive,
            trigger,
        });
        if (outcome.loaded && outcome.id) {
            ctx.setBusy(state, false);
            await ctx.openCampaign(state, outcome.id);
            return outcome;
        }
        return await failed(ctx, 'load save', outcome);
    } finally {
        ctx.setBusy(state, false);
    }
}

export async function runRestartAction(ctx, state, info, trigger) {
    if (state.busy || !info?.id) return { restarted: false, error: null };
    ctx.setBusy(state, true);
    try {
        const [{ confirmRestart }, overview] = await Promise.all([
            import('./components/save-load-dialog.js'),
            state.api.overview().catch(() => null),
        ]);
        if (!ctx.isCurrentSession(state)) return { restarted: false, error: null };
        const outcome = await confirmRestart({
            api: state.api,
            campaignId: info.id,
            title: info.title || 'Untitled',
            restart: info.restart || {},
            activeCampaigns: Array.isArray(overview?.active) ? overview.active : [],
            maxActive: overview?.limits?.maxActiveCampaigns ?? 12,
            trigger,
        });
        if (outcome.restarted && outcome.id) {
            ctx.setBusy(state, false);
            await ctx.openCampaign(state, outcome.id);
            return outcome;
        }
        return await failed(ctx, 'restart', outcome);
    } finally {
        ctx.setBusy(state, false);
    }
}

export async function runActivateCampaignAction(ctx, state, campaign, trigger) {
    if (state.busy || !campaign?.id) return { activated: false, error: null };
    ctx.setBusy(state, true);
    try {
        const [{ confirmActivateParked }, overview] = await Promise.all([
            import('./components/save-load-dialog.js'),
            state.api.overview().catch(() => null),
        ]);
        if (!ctx.isCurrentSession(state)) return { activated: false, error: null };
        const activeCampaigns = Array.isArray(overview?.active) ? overview.active : [];
        const maxActive = overview?.limits?.maxActiveCampaigns ?? 12;
        const outcome = await confirmActivateParked({
            api: state.api,
            campaign,
            activeCampaigns,
            maxActive,
            trigger,
        });
        if (outcome.activated) {
            ctx.setBusy(state, false);
            await ctx.openCampaign(state, campaign.id);
            return outcome;
        }
        return await failed(ctx, 'activate', outcome);
    } finally {
        ctx.setBusy(state, false);
    }
}

export function renderSetupRoute(ctx, state, overview) {
    return ctx.load(state, async isCurrent => {
        const [{ renderSetup }, rules, settings, scenarios, genres, personas, notes, lorebooks] = await Promise.all([
            import('./views/setup.js'),
            state.api.rules(),
            state.api.settings().catch(() => null),
            state.api.scenarios(),
            state.api.genres(),
            state.api.personas().catch(() => null),
            state.api.notes().catch(() => null),
            state.api.lorebooks().catch(() => null),
        ]);
        if (!isCurrent()) return;
        ctx.show(state, 'setup', renderSetup({
            overview,
            rules,
            scenarios,
            genres: genres?.genres || [],
            personas,
            notes,
            lorebooks,
            settings: settings?.values || null,
            storyteller: settings,
            kittyless: ctx.isKittyless(),
            api: state.api,
            activeProof: state.activeProof,
            signal: state.signal,
            initialUseArtPacks: state.setupUseArtPacks,
            onUseArtPacksChange: value => { state.setupUseArtPacks = Boolean(value); },
            initialMatchGmOutfit: state.setupMatchGmOutfit,
            onMatchGmOutfitChange: value => { state.setupMatchGmOutfit = Boolean(value); },
            actions: {
                back: () => {
                    state.setupUseArtPacks = null;
                    state.setupMatchGmOutfit = null;
                    void ctx.showHall(state);
                },
                artPacks: chapter => void ctx.showArtPacks(state, { setup: true, highlightChapter: chapter || '' }),
                assetStudio: () => void ctx.showAssetStudio(state, { setup: true }),
                begin: async body => {
                    ctx.setBusy(state, true);
                    const gen = state.generation;
                    try {
                        const result = await state.api.begin(body);
                        state.setupUseArtPacks = null;
                        state.setupMatchGmOutfit = null;
                        await ctx.showTable(state, result.campaign, gen);
                    } finally {
                        ctx.setBusy(state, false);
                    }
                },
                beginDraft: async (scenarioId, body, onProgress) => {
                    ctx.setBusy(state, true);
                    const gen = state.generation;
                    try {
                        const result = await waitAndBegin(state, await state.api.createDraft({ scenarioId }), body, onProgress);
                        state.setupUseArtPacks = null;
                        state.setupMatchGmOutfit = null;
                        if (ctx.isCurrentSession(state)) await ctx.showTable(state, result.campaign, gen);
                    } finally {
                        ctx.setBusy(state, false);
                    }
                },
                beginSurprise: async (draftId, body, onProgress) => {
                    ctx.setBusy(state, true);
                    const gen = state.generation;
                    try {
                        const result = await waitAndBegin(state, await state.api.draft(draftId), body, onProgress);
                        state.setupUseArtPacks = null;
                        state.setupMatchGmOutfit = null;
                        if (ctx.isCurrentSession(state)) await ctx.showTable(state, result.campaign, gen);
                    } finally {
                        ctx.setBusy(state, false);
                    }
                },
            },
        }));
    });
}

export function renderStudioRoute(ctx, state, from) {
    return ctx.load(state, async isCurrent => {
        const [{ renderTableStudio }, webSearchStatus] = await Promise.all([
            import('./views/table-studio.js'),
            state.api.webSearch().catch(() => null),
            ctx.ensureStudioStyles(),
        ]);
        if (!state.look.schema) await ctx.loadLook(state);
        if (!isCurrent()) return;
        const studio = await renderTableStudio({
            api: state.api,
            look: ctx.lookControls(state),
            webSearchStatus,
            campaignId: from.campaignId || '',
            perf: state.root.dataset.bkPerf,
            kittyless: ctx.isKittyless(),
            signal: state.signal,
            focus: from.focus || '',
            actions: {
                back: () => void (from.campaignId ? ctx.openCampaign(state, from.campaignId) : ctx.showHall(state)),
                artPacks: focus => void ctx.showArtPacks(state, { studio: true, campaignId: from.campaignId || '', highlightChapter: typeof focus === 'string' ? focus : '' }),
                assetStudio: () => void ctx.showAssetStudio(state, { studio: true, campaignId: from.campaignId || '' }),
                audio: () => state.audioReady,
                confirm: ctx.confirmDialog,
            },
        });
        if (!isCurrent()) return;
        ctx.show(state, 'studio', studio);
    });
}

function keepSetup(state, from) {
    return from.setup && state.current?.view === 'setup' ? state.root.firstElementChild : from.setupEl || null;
}

function backTo(ctx, state, from) {
    if (from.studio) return void ctx.showStudio(state, { campaignId: from.campaignId || '' });
    if (from.setup) {
        if (from.setupEl) {
            ctx.show(state, 'setup', from.setupEl);
            // A detached scroller forgets its offset, so put each pager back on its current page.
            for (const track of from.setupEl.querySelectorAll('.bk-pages')) {
                const page = Number(track.querySelector(':scope > [data-bk-active="true"]')?.dataset.bkPageIndex) || 0;
                track.scrollLeft = page * track.clientWidth;
            }
            return void from.setupEl.bkRefreshArt?.();
        }
        return void state.api.overview().then(overview => ctx.showSetup(state, overview));
    }
    if (from.campaignId) return void ctx.openCampaign(state, from.campaignId);
    return void ctx.showHall(state);
}

export function renderArtPacksRoute(ctx, state, from = {}) {
    from = { ...from, setupEl: keepSetup(state, from) };
    return ctx.load(state, async isCurrent => {
        const [{ renderArtPacks }, initial] = await Promise.all([
            import('./views/art-packs.js'),
            state.api.artPacks(),
        ]);
        if (!isCurrent()) return;
        ctx.show(state, 'art-packs', renderArtPacks({
            initial,
            api: state.api,
            highlightChapter: from.highlightChapter || '',
            actions: { back: () => backTo(ctx, state, from), loadStyles: () => soundStyles(state) },
        }));
    });
}

const soundStyles = state => state.audioReady?.then(audio => audio?.loadStyles());

export function renderAssetStudioRoute(ctx, state, from = {}) {
    from = { ...from, setupEl: keepSetup(state, from) };
    return ctx.load(state, async isCurrent => {
        const [{ renderAssetStudio }, initial] = await Promise.all([
            import('./views/asset-studio.js'),
            state.api.workshop(from.campaignId || ''),
            ctx.ensureStudioStyles(),
        ]);
        if (!isCurrent()) return;
        ctx.show(state, 'asset-studio', renderAssetStudio({
            campaignId: from.campaignId || '',
            initialSlot: from.slot || '',
            initialTab: from.tab || '',
            initial,
            api: state.api,
            actions: { back: () => backTo(ctx, state, from), loadStyles: () => soundStyles(state), audioChanged: () => state.audioReady?.then(a => a?.refresh()) },
        }), { campaignId: from.campaignId || '' });
    });
}
