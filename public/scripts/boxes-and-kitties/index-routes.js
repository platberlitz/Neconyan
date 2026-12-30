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

// Busy guard, then dialog, campaign or the reason it failed.
async function runDialog(ctx, state, { id, label, withOverview = true, extra = null, open, next = null }) {
    if (state.busy || !id) return { error: null };
    ctx.setBusy(state, true);
    try {
        const [dialog, overview, more] = await Promise.all([
            import('./components/save-load-dialog.js'),
            withOverview ? state.api.overview().catch(() => null) : null,
            extra?.().catch(() => null),
        ]);
        if (!ctx.isCurrentSession(state)) return { error: null };
        const outcome = await open(dialog, {
            api: state.api,
            activeCampaigns: Array.isArray(overview?.active) ? overview.active : [],
            // Games of the other kind hold places too, and cannot be parked from here.
            maxActive: (overview?.limits?.maxActiveCampaigns ?? 12) - (overview?.othersActive ?? 0),
        }, more);
        const target = next?.(outcome);
        if (target) {
            ctx.setBusy(state, false);
            await ctx.openCampaign(state, target);
        } else if (outcome.error) {
            console.error(`Boxes & Kitties ${label}:`, outcome.error);
            await callGenericPopup(ctx.messageFor(outcome.error), POPUP_TYPE.TEXT, '', { okButton: 'OK' });
        }
        return outcome;
    } finally {
        ctx.setBusy(state, false);
    }
}

const openKamigeSaves = (ctx, opts) => Promise.all([ctx.ensureLazyStyles('kamige'), import('./views/kamige-saves.js')]).then(([, m]) => m.openSaves(opts));

export function runSaveCampaignAction(ctx, state, view, trigger) {
    return runDialog(ctx, state, {
        id: view?.id,
        label: 'save',
        withOverview: false,
        open: (dialog, { api }) => state.root.dataset.bkKind ? openKamigeSaves(ctx, { api, view, trigger }) : dialog.confirmSaveOnce({
            api,
            campaignId: view.id,
            seq: view.state?.seq ?? 0,
            revision: view.save?.revision ?? 0,
            turn: view.state?.turn ?? 0,
            act: view.state?.act ?? 1,
            trigger,
        }),
    });
}

export function runLoadSaveAction(ctx, state, info, trigger) {
    return runDialog(ctx, state, {
        id: info?.id,
        label: 'load save',
        extra: () => state.api.campaignSave(info.id),
        open: (dialog, common, save) => state.root.dataset.bkKind ? openKamigeSaves(ctx, { ...common, id: info.id, trigger }) : dialog.confirmLoadSave({
            ...common,
            campaignId: info.id,
            title: info.title || 'Untitled',
            save: save || info.save || {},
            isEnded: Boolean(info.isEnded),
            tier: info.tier || '',
            isIroncat: info.tier === 'ironcat',
            kittyless: ctx.isKittyless(),
            trigger,
        }),
        next: outcome => outcome.loaded && outcome.id,
    });
}

export function runRestartAction(ctx, state, info, trigger) {
    return runDialog(ctx, state, {
        id: info?.id,
        label: 'restart',
        open: (dialog, common) => dialog.confirmRestart({
            ...common,
            campaignId: info.id,
            title: info.title || 'Untitled',
            restart: info.restart || {},
            trigger,
        }),
        next: outcome => outcome.restarted && outcome.id,
    });
}

export function runActivateCampaignAction(ctx, state, campaign, trigger) {
    return runDialog(ctx, state, {
        id: campaign?.id,
        label: 'activate',
        open: (dialog, common) => dialog.confirmActivateParked({ ...common, campaign, trigger }),
        next: outcome => outcome.activated && campaign.id,
    });
}

// Setup's files are fetched while the Hall is read, not after 'New game'.
export function warmSetup() {
    return import('./views/setup.js');
}

export function renderSetupRoute(ctx, state, overview, make = false) {
    const entry = make === true ? 'make' : 'new';
    const setupKey = `bk-setup:${state.root.dataset.bkKind || 'campaign'}:${entry}`;
    let resume = null;
    try {
        if (!overview) resume = JSON.parse(sessionStorage.getItem(setupKey));
        else sessionStorage.removeItem(setupKey);
    } catch { /* Setup can still open without browser storage. */ }
    const forgetSetup = () => {
        state.setupUseArtPacks = null;
        state.setupMatchGmOutfit = null;
    };
    const beginWith = start => async (...args) => {
        ctx.setBusy(state, true);
        const gen = state.generation;
        try {
            const result = await start(...args);
            forgetSetup();
            if (ctx.isCurrentSession(state)) await ctx.showTable(state, result.campaign, gen);
        } finally {
            ctx.setBusy(state, false);
        }
    };
    return ctx.load(state, async isCurrent => {
        const [{ renderSetup }, rules, settings, scenarios, genres, personas, notes, lorebooks, kamigeSetup, initialOverview] = await Promise.all([
            import('./views/setup.js'),
            state.api.rules(),
            state.api.settings().catch(() => null),
            state.api.scenarios(),
            state.api.genres(),
            state.api.personas().catch(() => null),
            state.api.notes().catch(() => null),
            state.api.lorebooks().catch(() => null),
            state.root.dataset.bkKind ? import('./views/kamige-setup.js') : null,
            overview ?? state.api.overview(),
            state.root.dataset.bkKind ? ctx.ensureLazyStyles('kamige') : null,
        ]);
        if (!isCurrent()) return;
        const missingAsNull = error => {
            if (error?.status === 404) return null;
            throw error;
        };
        const [cast, previous] = await Promise.all([
            resume?.castId ? state.api.castSelection(resume.castId).catch(missingAsNull) : null,
            resume?.draftId ? state.api.draft(resume.draftId).catch(missingAsNull) : null,
        ]);
        if (!isCurrent()) return;
        const recovery = [
            resume?.castId && !cast ? 'Your saved invitations are gone. You can invite those characters again.' : null,
            resume?.draftId && !previous ? 'Your saved story setup has expired. You can choose the story again.' : null,
        ].filter(Boolean);
        const kamige = kamigeSetup?.createKamigeSetup(scenarios.bundled) ?? null;
        const setup = renderSetup({
            overview: initialOverview,
            rules,
            scenarios,
            genres: [...(kamige?.genres ?? []), ...(genres?.genres || [])],
            kamige,
            personas,
            notes,
            lorebooks,
            settings: settings?.values || null,
            storyteller: settings,
            kittyless: ctx.isKittyless(),
            api: state.api,
            activeProof: state.activeProof,
            castGroups: state.castGroups,
            signal: state.signal,
            initialUseArtPacks: state.setupUseArtPacks,
            onUseArtPacksChange: value => { state.setupUseArtPacks = Boolean(value); },
            initialMatchGmOutfit: state.setupMatchGmOutfit,
            onMatchGmOutfitChange: value => { state.setupMatchGmOutfit = Boolean(value); },
            resume: resume ? { ...resume, cast, previous: previous?.draft } : null,
            recovery,
            actions: {
                back: () => {
                    forgetSetup();
                    void ctx.showHall(state);
                },
                artPacks: chapter => void ctx.showArtPacks(state, { setup: true, highlightChapter: chapter || '' }),
                assetStudio: () => void ctx.showAssetStudio(state, { setup: true }),
                begin: beginWith(body => state.api.begin(body)),
                beginDraft: beginWith(async (scenarioId, body, onProgress) => waitAndBegin(state, await state.api.createDraft({ scenarioId }), body, onProgress)),
                beginSurprise: beginWith(async (draftId, body, onProgress) => waitAndBegin(state, await state.api.draft(draftId), body, onProgress)),
            },
        });
        setup.dataset.bkSetupEntry = entry;
        ctx.show(state, 'setup', setup);
        setup.bkRestoreStep();
        kamigeSetup?.followSetup(state.root);
        window.addEventListener('pagehide', () => {
            if (!setup.isConnected || state.root.dataset.bkView !== 'setup') return;
            try {
                sessionStorage.setItem(setupKey, JSON.stringify(setup.bkReadSetup()));
            } catch { /* Nothing to restore if browser storage is unavailable. */ }
        }, { once: true, signal: state.signal });
        if (make?.card) await setup.bkMake(make);
        else if (!recovery.length && (resume?.inBuilder || (make && !resume))) await setup.bkMake(resume?.builderId);
        if (resume && isCurrent()) {
            try { sessionStorage.removeItem(setupKey); } catch { /* Browser storage is optional. */ }
        }
    }, entry);
}

export function renderAlbumRoute(ctx, state, focus = '') {
    return ctx.load(state, async isCurrent => {
        const [{ renderAlbum }, album] = await Promise.all([
            import('./views/kamige-album.js'),
            state.api.call('GET', '/kamige/album').catch(() => null),
            ctx.ensureLazyStyles('kamige'),
        ]);
        if (!isCurrent()) return;
        const page = renderAlbum({
            album,
            api: state.api,
            focus,
            actions: { back: () => void ctx.showHall(state), openChronicle: id => void ctx.openChronicle(state, id) },
        });
        ctx.show(state, 'album', page.element);
        page.begin();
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
