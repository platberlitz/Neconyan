import { loadStylesheetAsync } from '../dynamic-styles.js';
import { registerBackgroundMemoryHandler } from '../background-memory-saver.js';
import { KAMIGE_MAKER_NAME } from '../kamige-name.js';
import { POPUP_RESULT, POPUP_TYPE, callGenericPopup } from '../popup.js';
import { createApi } from './api.js';
import { button, clear, h, heading, icon } from './ui.js';
import { lookCss } from './look-css.js';
import { cleanRoute, isCampaignId } from './shared/ids.js';
import { PERF_STORAGE_KEY, autoPerf, craftFor, normalisePerf } from './shared/craft.js';

const sheetUrl = part => `css/neconyan-boxes-and-kitties${part}.css`;
const BASE_STYLESHEETS = Object.freeze([
    ['bk-stylesheet', sheetUrl('')],
    ['bk-panels-stylesheet', sheetUrl('-panels')],
    ['bk-layouts-stylesheet', sheetUrl('-layouts')],
    ['bk-effects-stylesheet', sheetUrl('-effects')],
]);
const PHONE_QUERY = '(max-width: 768px)';
const GENRE_HUES = Object.freeze({
    'cosmic-horror': 262,
    'cosy-mystery': 32,
    'high-fantasy': 45,
    'dark-fantasy': 5,
    'gothic-horror': 280,
    'cyberpunk': 300,
    'space-opera': 220,
    'post-apocalypse': 30,
    'noir-detective': 210,
    'weird-west': 25,
    'pirate-seas': 195,
    'steampunk': 35,
    'urban-fantasy': 260,
    'wuxia': 140,
    'survival-wilderness': 100,
    'heist-caper': 50,
    'romance': 345,
});

let session = null;

function isKittyless() {
    return document.documentElement.dataset.sbKittyless === 'true';
}

// Moving a loaded sheet makes the browser fetch it again, so one already in order stays put.
function placeBefore(node, mark) {
    if (!mark) {
        if (!node.isConnected) document.head.append(node);
    } else if (!node.isConnected || mark.compareDocumentPosition(node) & 4) mark.before(node);
}

const loadSheet = (href, id) => loadStylesheetAsync(href, { id, priority: 'high' }).catch((error) => {
    document.getElementById(id)?.remove();
    throw error;
});

function ensureStyles() {
    const loads = BASE_STYLESHEETS.map(([id, href]) => loadSheet(href, id));
    let mark = document.getElementById('custom-style');
    for (const id of [...BASE_STYLESHEETS.map(([id]) => id), 'bk-studio-stylesheet', 'bk-ui-vars', 'bk-look-custom', 'bk-dialogue-colours'].reverse()) {
        const node = document.getElementById(id) || (/sheet/.test(id) ? null : h('style', { id }));
        if (!node) continue;
        placeBefore(node, mark);
        mark = node;
    }
    return Promise.all(loads);
}

function ensureLazyStyles(key) {
    const id = `bk-${key}-stylesheet`;
    const loading = loadSheet(sheetUrl(`-${key}`), id);
    const link = document.getElementById(id);
    if (link) placeBefore(link, document.getElementById('bk-ui-vars'));
    return loading;
}

const ensureStudioStyles = () => ensureLazyStyles('studio');

function setUiVars(genre) {
    if (session) session.genre = genre;
    writeUiVars(session, genre);
}

function writeUiVars(state, genre = state?.genre ?? '') {
    const vars = document.getElementById('bk-ui-vars');
    if (!vars) return;
    const hue = GENRE_HUES[genre];
    const look = state?.look?.drawn;
    if (look) {
        vars.textContent = lookCss(look.values, look.preset, Number.isFinite(hue) ? hue : null);
        return;
    }
    vars.textContent = Number.isFinite(hue) ? `#bk-root { --bk-genre-hue: ${hue}; }` : '';
}

function drawLook(state) {
    state.look.runtime?.drawLookRuntime(state, writeUiVars);
}

async function loadLook(state) {
    try {
        const runtime = await import('./look-runtime.js');
        state.look.runtime = runtime;
        await runtime.initLookRuntime(state, writeUiVars);
    } catch (error) {
        if (error?.name !== 'AbortError') console.warn('Boxes & Kitties look did not load.', error);
    }
}

function lookControls(state) {
    const ctrl = () => state.look.runtime?.createLookControls(state, () => drawLook(state));
    return {
        get: () => ({ ...state.look }),
        draw: patch => ctrl()?.draw(patch) ?? state.look.drawn,
        setCampaignLook: (campaignId, campaignUi) => ctrl()?.setCampaignLook(campaignId, campaignUi) ?? state.look.drawn,
        setCampaignColours: (campaignId, data) => ctrl()?.setCampaignColours(campaignId, data) ?? state.look.resolvedColours,
        setSpeakers: speakers => ctrl()?.setSpeakers(speakers) ?? state.look.resolvedColours,
        saveSpeakerColours: async (campaignId, payload) => {
            if (!state.look.runtime) await loadLook(state);
            return ctrl()?.saveSpeakerColours(campaignId, payload);
        },
        getResolvedColours: () => ctrl()?.getResolvedColours() ?? state.look.resolvedColours,
        safeBypass: bypass => ctrl()?.safeBypass(bypass) ?? state.look.drawn,
        resetCustomCss: async campaignId => {
            if (!state.look.runtime) await loadLook(state);
            return ctrl()?.resetCustomCss(campaignId);
        },
        adopt: settings => ctrl()?.adopt(settings),
    };
}

function skeleton() {
    return h('div', { class: 'bk-skeleton', 'aria-busy': 'true' }, [
        h('div', { class: 'bk-skeleton-bar' }),
        h('div', { class: 'bk-skeleton-card' }),
        h('div', { class: 'bk-skeleton-card' }),
        h('div', { class: 'bk-skeleton-card' }),
    ]);
}

function errorPanel(message, { retry, close }) {
    return h('section', { class: 'bk-problem', role: 'alert' }, [
        h('span', { class: 'bk-problem-mark' }, [icon('fa-triangle-exclamation')]),
        heading('Boxes & Kitties could not load', 2, 'bk-heading bk-problem-title'),
        h('p', { class: 'bk-quiet', text: message }),
        h('div', { class: 'bk-problem-actions', dataset: { bkPair: 'true' } }, [
            button('Try again', { variant: 'primary', iconName: 'fa-rotate', className: 'bk-retry', onclick: retry }),
            button('Close', { iconName: 'fa-xmark', className: 'bk-close', dataset: { bkPeer: 'true' }, onclick: close }),
        ]),
    ]);
}

function messageFor(error) {
    if (error?.message && error.name === 'BkRequestError') return error.message;
    return 'Check your connection and try again.';
}

async function confirmDialog({ title, text, ok = 'OK', cancel = 'Cancel' }) {
    const content = h('div', { class: 'bk-confirm' }, [
        h('h3', { text: title }),
        h('p', { text }),
    ]);
    const result = await callGenericPopup(content, POPUP_TYPE.CONFIRM, '', { okButton: ok, cancelButton: cancel });
    return result === POPUP_RESULT.AFFIRMATIVE;
}

function leaveMode() {
    if (document.querySelector('#chat .mes')) {
        window.dispatchEvent(new CustomEvent('sb:activate-neconyan-mode', { detail: { mode: 'roleplay' } }));
        return;
    }
    if (typeof globalThis.NeconyanShell?.showHome === 'function') {
        void globalThis.NeconyanShell.showHome();
        return;
    }
    void close();
}

function syncRootState(root) {
    const html = document.documentElement;
    root.dataset.bkCraft = craftFor({ shellStyle: html.dataset.sbTheme || '', kittyless: isKittyless() });
    root.dataset.bkDevice = window.matchMedia(PHONE_QUERY).matches ? 'phone' : 'desktop';
    root.dataset.bkMotif = isKittyless() ? 'diamond' : 'paw';
}

function quickPerf() {
    let stored = '';
    try { stored = localStorage.getItem(PERF_STORAGE_KEY) || ''; } catch { stored = ''; }
    const manual = normalisePerf(stored);
    if (manual) return { choice: manual, resolved: manual };
    const resolved = autoPerf({
        lowMemory: document.body.classList.contains('low-memory-mode') || document.documentElement.dataset.sbLowMemory === 'true',
        reducedMotion: document.body.classList.contains('reduced-motion') || window.matchMedia('(prefers-reduced-motion: reduce)').matches,
        touch: Boolean(window.matchMedia?.('(pointer: coarse)')?.matches),
        narrow: Boolean(window.matchMedia?.(PHONE_QUERY)?.matches),
        deviceMemory: Number(navigator.deviceMemory) || 0,
        cores: Number(navigator.hardwareConcurrency) || 0,
    });
    return { choice: 'auto', resolved };
}

// The open root says which kind of game is on screen; the shell and the lists read it there.
function setKind(root, kind) {
    const changed = (root.dataset.bkKind ?? '') !== kind;
    if (kind) root.dataset.bkKind = kind;
    else delete root.dataset.bkKind;
    root.setAttribute('aria-label', kind ? KAMIGE_MAKER_NAME : 'Boxes & Kitties');
    // A link can open either kind, so the shell hears which one it turned out to be.
    if (changed && root.isConnected) root.dispatchEvent(new CustomEvent('bk-kind', { bubbles: true }));
}

function createSession({ activeProof, castGroups }, kind) {
    const controller = new AbortController();
    const { signal } = controller;
    const api = createApi({ signal, kind: () => root.dataset.bkKind });
    const sheld = document.getElementById('sheld');
    const initialPerf = quickPerf();
    const initialPhone = Boolean(window.matchMedia?.(PHONE_QUERY)?.matches);
    const root = h('div', {
        id: 'bk-root',
        class: 'bk-root',
        role: 'region',
        dataset: { bkView: 'hall', bkPerf: initialPerf.resolved, bkPerfChoice: initialPerf.choice, bkLayout: initialPhone ? 'phantom-stage' : 'storybook-folio', bkFlow: 'pages' },
    });
    setKind(root, kind);
    const onRootKey = event => {
        if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
        const target = event.target instanceof HTMLElement ? event.target : null;
        if (!target) return;
        const role = target.getAttribute('role');
        if (role === 'tab' || role === 'radio' || role === 'menuitem') {
            const containerRole = role === 'tab' ? 'tablist' : (role === 'radio' ? 'radiogroup' : 'menu');
            const container = target.closest(`[role="${containerRole}"]`);
            if (!container) return;
            const prevKeys = role === 'menuitem' ? ['ArrowUp'] : (role === 'tab' ? ['ArrowLeft'] : ['ArrowLeft', 'ArrowUp']);
            const nextKeys = role === 'menuitem' ? ['ArrowDown'] : (role === 'tab' ? ['ArrowRight'] : ['ArrowRight', 'ArrowDown']);
            const isPrev = prevKeys.includes(event.key);
            const isNext = nextKeys.includes(event.key);
            const isHome = event.key === 'Home';
            const isEnd = event.key === 'End';
            if (!isPrev && !isNext && !isHome && !isEnd) return;
            const items = [...container.querySelectorAll(`[role="${role}"]:not([disabled]):not([hidden])`)]
                .filter(node => node.offsetParent !== null || node.getClientRects().length > 0);
            const index = items.indexOf(target);
            if (index < 0 || items.length < 2) return;
            event.preventDefault();
            const nextIndex = isHome ? 0 : (isEnd ? items.length - 1 : (index + (isNext ? 1 : -1) + items.length) % items.length);
            const nextItem = items[nextIndex];
            nextItem.focus();
            if (role !== 'menuitem') nextItem.click();
        }
    };
    root.addEventListener('keydown', onRootKey);
    // What the keyboard reaches is shown, clear of sticky bars. The page may still grow: it looks twice.
    let looking;
    document.addEventListener('keydown', ({ key }) => {
        const from = document.activeElement;
        clearTimeout(looking);
        const look = seen => {
            const at = document.activeElement;
            if (at === from || !root.contains(at) || (seen && seen !== at)) return;
            if (!seen) looking = setTimeout(look, 150, at);
            for (let page = at; (page = page.parentElement);) {
                if (!/auto|scroll/.test(getComputedStyle(page).overflowY)) continue;
                const [box, frame] = [at, page].map(node => node.getBoundingClientRect());
                if (box.top - parseFloat(getComputedStyle(at).scrollMarginTop) < frame.top - 1) at.scrollIntoView();
                else if (box.bottom > frame.bottom + 1) at.scrollIntoView({ block: 'nearest' });
            }
        };
        if (/^(Tab|Arrow)/.test(key)) looking = setTimeout(look, 50);
    }, { capture: true, signal });
    const state = {
        controller,
        signal,
        api,
        activeProof,
        castGroups,
        root,
        sheld,
        table: null,
        busy: 0,
        generation: 0,
        cleanup: [],
        current: null,
        genre: '',
        setupUseArtPacks: null,
        look: { schema: null, compiler: null, revision: 0, values: null, ui: null, device: null, campaignId: null, campaignUi: null, campaignColours: null, speakers: null, resolvedColours: null, safeBypass: false, customCssActive: false, drawn: null },
    };

    const media = window.matchMedia(PHONE_QUERY);
    const onMedia = () => {
        syncRootState(root);
        drawLook(state);
    };
    media.addEventListener('change', onMedia);
    state.cleanup.push(() => media.removeEventListener('change', onMedia));

    // Home may still be showing while the mode opens; only Home coming back afterwards closes it.
    let homeVisible = document.body.classList.contains('neconyan-home-visible');
    let lastSurfaceTone = document.documentElement.dataset.sbSurfaceTone || '';
    const observer = new MutationObserver(() => {
        const homeNow = document.body.classList.contains('neconyan-home-visible');
        const homeReturned = homeNow && !homeVisible;
        homeVisible = homeNow;
        if (homeReturned) {
            void close();
            return;
        }
        syncRootState(root);
        const toneNow = document.documentElement.dataset.sbSurfaceTone || '';
        if (toneNow !== lastSurfaceTone) {
            lastSurfaceTone = toneNow;
            drawLook(state);
        }
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-sb-theme', 'data-sb-kittyless', 'data-sb-surface-tone'] });
    observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    state.cleanup.push(() => observer.disconnect());

    const applyPerfState = perfState => {
        if (session !== state || signal.aborted) return;
        root.dataset.bkPerf = perfState.resolved;
        root.dataset.bkPerfChoice = perfState.choice;
        state.table?.setPerf?.(perfState.resolved);
        drawLook(state);
    };
    void import('./perf.js').then(mod => {
        if (session !== state || signal.aborted) return;
        applyPerfState(mod.describePerf());
        state.cleanup.push(mod.subscribePerfChanges(applyPerfState, { signal }));
    }).catch(() => {});
    state.audioReady = import('./audio/runtime.js').then(mod => {
        if (session !== state || signal.aborted) return null;
        state.audio = mod.createAudio(state, () => ensureLazyStyles('audio'), {
            packs: focus => void showArtPacks(state, { highlightChapter: focus || '' }),
        });
        state.cleanup.push(() => state.audio.dispose());
        state.audio.view(state.current?.view);
        return state.audio;
    }).catch(() => null);

    state.cleanup.push(registerBackgroundMemoryHandler({
        release() {
            if (state.busy || state.current?.view !== 'table') return undefined;
            const campaignId = state.current.campaignId;
            state.table?.destroy();
            state.table = null;
            clear(root);
            root.append(skeleton());
            return async isCurrent => {
                if (!isCurrent() || session !== state) return false;
                await openCampaign(state, campaignId);
                return true;
            };
        },
        releaseCache() {
            state.table?.releaseCache?.({ aggressive: true });
        },
    }));

    syncRootState(root);
    return state;
}

function setBusy(state, value) {
    state.busy = Math.max(0, state.busy + (value ? 1 : -1));
}

function syncSetupLink(state, entry) {
    if (!entry && !state.setupLink) return;
    const url = new URL(window.location.href);
    if (entry) {
        state.setupLink = state.root.dataset.bkKind === 'kamige' ? 'kamige-maker' : 'boxes-and-kitties';
        url.searchParams.set('neconyanView', state.setupLink);
        url.searchParams.set('bkSetup', entry);
    } else {
        if (url.searchParams.get('neconyanView') === state.setupLink && url.searchParams.has('bkSetup')) {
            url.searchParams.delete('neconyanView');
            url.searchParams.delete('bkSetup');
        }
        state.setupLink = null;
    }
    if (url.href !== window.location.href) window.history.replaceState(window.history.state, '', url);
}

function show(state, name, element, current = {}) {
    if (session !== state) return;
    if (state.table) {
        state.table.destroy();
        state.table = null;
    }
    state.current = { view: name, ...current };
    state.root.dataset.bkView = name;
    document.body.classList.toggle('bk-at-table', name === 'table' && element.classList.contains('bk-table-view'));
    syncSetupLink(state, name === 'setup' ? element.dataset.bkSetupEntry : null);
    if (name !== 'table') {
        delete state.root.dataset.bkTier;
        delete state.root.dataset.bkGenre;
        setUiVars('');
    }
    const hadFocus = document.activeElement instanceof Node && state.root.contains(document.activeElement);
    clear(state.root);
    state.root.append(element);
    state.root.scrollTop = 0;
    state.audio?.view(name);
    if (hadFocus && name !== 'table') {
        const headingNode = element.querySelector('h1, h2');
        if (headingNode instanceof HTMLElement) {
            if (!headingNode.hasAttribute('tabindex')) headingNode.tabIndex = -1;
            headingNode.focus({ preventScroll: true });
        }
    }
}

async function load(state, task, setupEntry) {
    const generation = ++state.generation;
    if (setupEntry) syncSetupLink(state, setupEntry);
    if (state.current?.view !== 'table') {
        clear(state.root);
        state.root.append(skeleton());
    }
    try {
        await task(() => generation === state.generation && session === state);
    } catch (error) {
        if (error?.name === 'AbortError' || session !== state || generation !== state.generation) return;
        console.error('Boxes & Kitties:', error);
        const panel = errorPanel(messageFor(error), {
            retry: () => void load(state, task, setupEntry),
            close: () => leaveMode(),
        });
        if (setupEntry) panel.dataset.bkSetupEntry = setupEntry;
        show(state, setupEntry ? 'setup' : state.current?.view || 'hall', panel);
    }
}

async function removeCampaignAction(state, campaign, trigger = null) {
    if (session !== state) return;
    setBusy(state, true);
    try {
        const { confirmAndRemoveCampaign } = await import('./components/delete-campaign.js');
        if (session !== state) return;
        const outcome = await confirmAndRemoveCampaign({ api: state.api, campaign, trigger });
        if (session !== state) return;
        if (outcome.deleted) {
            await showHall(state);
        } else if (outcome.error) {
            console.error('Boxes & Kitties delete:', outcome.error);
            await callGenericPopup(messageFor(outcome.error), POPUP_TYPE.TEXT, '', { okButton: 'OK' });
        }
    } finally {
        setBusy(state, false);
    }
}

function routeCtx() {
    return {
        isCurrentSession: state => session === state,
        isKittyless,
        setBusy,
        messageFor,
        load,
        show,
        loadLook,
        lookControls,
        ensureLazyStyles,
        ensureStudioStyles,
        confirmDialog,
        showHall,
        showSetup,
        showTable,
        openCampaign,
        openChronicle,
        showStudio,
        showArtPacks,
        showAssetStudio,
    };
}

function viaRoutes(name, args) {
    return import('./index-routes.js').then(mod => mod[name](routeCtx(), ...args));
}

function saveCampaignAction(...args) { return viaRoutes('runSaveCampaignAction', args); }
function loadSaveAction(...args) { return viaRoutes('runLoadSaveAction', args); }
function restartAction(...args) { return viaRoutes('runRestartAction', args); }
function activateCampaignAction(...args) { return viaRoutes('runActivateCampaignAction', args); }

function plainLook(state) {
    Object.assign(state.look, { campaignId: null, campaignUi: null, campaignColours: null, speakers: null });
    drawLook(state);
}

function showHall(state) {
    plainLook(state);
    return load(state, async isCurrent => {
        // The Hall's words come in the same wait as its games, so no other title is ever painted.
        const [overview, archive, { renderHall }, labels] = await Promise.all([
            state.api.overview(),
            state.api.archive(),
            import('./views/hall.js'),
            state.root.dataset.bkKind ? import('./shared/kamige-hall-labels.js') : null,
        ]);
        if (!isCurrent()) return;
        show(state, 'hall', renderHall({
            overview,
            archive,
            kittyless: isKittyless(),
            words: labels?.KAMIGE_HALL_WORDS,
            actions: {
                newGame: () => void showSetup(state, overview),
                make: labels ? () => void showSetup(state, overview, true) : null,
                album: labels ? id => void viaRoutes('renderAlbumRoute', [state, id]) : null,
                close: () => leaveMode(),
                openCampaign: id => void openCampaign(state, id),
                openChronicle: id => void openChronicle(state, id),
                moreArchive: cursor => state.api.archive(cursor).then(page => (isCurrent() ? page : null)),
                loadSave: (info, trigger) => void loadSaveAction(state, info, trigger),
                activateCampaign: (campaign, trigger) => void activateCampaignAction(state, campaign, trigger),
                removeCampaign: (campaign, trigger) => void removeCampaignAction(state, campaign, trigger),
                studio: () => void showStudio(state, {}),
                workshop: () => void showAssetStudio(state, {}),
            },
        }));
        viaRoutes('warmSetup', []).catch(() => {});
    });
}

function showSetup(state, overview, make = false) {
    return load(state, () => viaRoutes('renderSetupRoute', [state, overview, make]));
}

async function showTable(state, view, gen = state.generation) {
    const live = () => session === state && gen === state.generation;
    const { createTable } = await import('./views/table.js');
    // A late battle panel moves buttons from under a press.
    if (view.state.battle || view.state.battleClose) await Promise.all([import('./views/battle.js'), ensureLazyStyles('battle')]).catch(() => {});
    // The first page of a kamige is drawn with its reader, never in full first.
    const [scene = null] = view.state.kamige ? await Promise.all([import('./views/kamige-scene.js'), ensureLazyStyles('kamige')]).catch(() => []) : [];
    // A kamige has its own look from its first page; Begin comes here without it.
    if (view.state.kamige && state.look.campaignId !== view.id) {
        const [look, colours] = await Promise.all(campaignLook(state, view.id));
        if (live()) adoptCampaignLook(state, view.id, look, colours, view);
    }
    if (!live()) return;
    // A link can open either kind of game from either mode.
    setKind(state.root, view.state.kamige ? 'kamige' : '');
    const actions = {
        back: () => void showHall(state),
        sealed: id => void showEnding(state, id),
        confirm: confirmDialog,
        saveCampaign: (currentView, trigger) => saveCampaignAction(state, currentView, trigger),
        loadSave: (info, trigger) => void loadSaveAction(state, info, trigger),
        activateCampaign: (campaign, trigger) => void activateCampaignAction(state, campaign, trigger),
        studio: focus => void showStudio(state, { campaignId: view.id, focus: typeof focus === 'string' ? focus : '' }),
        safeLook: () => void lookControls(state).resetCustomCss(view.id),
        artPacks: chapter => void showArtPacks(state, { campaignId: view.id, highlightChapter: chapter || '' }),
        assetStudio: slot => void showAssetStudio(state, { campaignId: view.id, slot: typeof slot === 'string' ? slot : '' }),
        ensureBattleStyles: () => ensureLazyStyles('battle'),
        ensurePlayStyles: () => ensureLazyStyles('play'),
        audio: () => state.audioReady,
    };
    for (const key in actions) {
        const run = actions[key];
        actions[key] = (...args) => live() && run(...args);
    }
    const table = createTable({
        api: state.api,
        view,
        kittyless: isKittyless(),
        perf: state.root.dataset.bkPerf,
        flow: state.look?.drawn?.values?.type?.flow || state.root.dataset.bkFlow || 'pages',
        scene,
        setBusy: value => setBusy(state, value),
        actions,
    });
    show(state, 'table', table.element, { campaignId: view.id });
    state.table = table;
    state.root.dataset.bkTier = view.frozen?.tier || '';
    state.root.dataset.bkGenre = view.frozen?.genre || '';
    setUiVars(view.frozen?.genre || '');
}

function campaignLook(state, id) {
    return [state.api.campaignLook(id).catch(() => null), state.api.campaignColours(id, { limit: 128 }).catch(() => null)];
}

function adoptCampaignLook(state, id, campLook, campColours, view) {
    state.look.campaignId = id;
    state.look.campaignUi = campLook?.ui ? state.look.schema?.safeUi(campLook.ui) ?? campLook.ui : null;
    state.look.campaignColours = campColours ? { campaignId: id, revision: campColours.revision ?? 0, entries: campColours.entries ?? {} } : null;
    state.look.speakers = state.look.runtime?.extractSpeakersFromView(view) ?? null;
    drawLook(state);
}

function openCampaign(state, id) {
    return load(state, async isCurrent => {
        try {
            const [view, campLook, campColours] = await Promise.all([
                state.api.campaign(id),
                ...campaignLook(state, id),
            ]);
            if (!isCurrent()) return;
            adoptCampaignLook(state, id, campLook, campColours, view);
            await showTable(state, view);
        } catch (error) {
            if (error?.code === 'campaign_sealed' && isCurrent()) {
                await showEnding(state, id);
                return;
            }
            throw error;
        }
    });
}

function showEnding(state, id) {
    return load(state, async isCurrent => {
        const [{ renderEnding }, result] = await Promise.all([import('./views/ending.js'), state.api.chronicle(id)]);
        if (!isCurrent()) return;
        show(state, 'ending', renderEnding({
            result,
            kittyless: isKittyless(),
            actions: {
                back: () => void showHall(state),
                openChronicle: () => void openChronicle(state, id, result),
                loadSave: (info, trigger) => void loadSaveAction(state, info, trigger),
                restart: (info, trigger) => void restartAction(state, info, trigger),
            },
        }), { campaignId: id });
    });
}

function openChronicle(state, id, known = null) {
    return load(state, async isCurrent => {
        const [{ renderChronicle }, result, campLook, campColours] = await Promise.all([
            import('./views/chronicle.js'),
            known ? Promise.resolve(known) : state.api.chronicle(id),
            ...campaignLook(state, id),
        ]);
        if (!isCurrent()) return;
        adoptCampaignLook(state, id, campLook, campColours, result);
        show(state, 'chronicle', renderChronicle({
            result,
            campaignId: id,
            api: state.api,
            kittyless: isKittyless(),
            chapters: Boolean(state.root.dataset.bkKind),
            signal: state.signal,
            actions: {
                back: () => void showHall(state),
                loadSave: (info, trigger) => void loadSaveAction(state, info, trigger),
                restart: (info, trigger) => void restartAction(state, info, trigger),
                remove: (campaign, trigger) => void removeCampaignAction(state, campaign, trigger),
            },
        }), { campaignId: id });
    });
}

function showStudio(state, from) {
    return viaRoutes('renderStudioRoute', [state, from]);
}

function showArtPacks(state, from = {}) {
    return viaRoutes('renderArtPacksRoute', [state, from]);
}

function showAssetStudio(state, from = {}) {
    return viaRoutes('renderAssetStudioRoute', [state, from]);
}

/** `card` is a character chosen in the library, to make a story from. */
function route(state, value, card = '') {
    if (card) {
        plainLook(state);
        return load(state, async () => viaRoutes('renderSetupRoute', [state, await state.api.overview(), { card }]));
    }
    const { campaign, chronicle, setup } = cleanRoute(value);
    if (campaign && isCampaignId(campaign)) return openCampaign(state, campaign);
    if (chronicle) return openChronicle(state, chronicle);
    if (setup === 'new' || (setup === 'make' && state.root.dataset.bkKind === 'kamige')) return showSetup(state, null, setup === 'make');
    return showHall(state);
}

export async function open(options = {}) {
    const kind = options.kind === 'kamige' ? 'kamige' : '';
    if (session && (session.root.dataset.bkKind ?? '') !== kind) await close();
    if (session) {
        if (options.route || options.card) await route(session, options.route, options.card);
        return true;
    }
    const state = createSession(options, kind);
    session = state;
    globalThis.NeconyanBoxesAndKitties = Object.freeze({ isBusy: () => Boolean(session?.busy) });

    state.root.append(skeleton());
    document.body.append(state.root);
    document.body.classList.add('bk-open');
    if (state.sheld) state.sheld.inert = true;

    const look = loadLook(state);
    const start = () => ensureStyles().then(async () => {
        await look;
        if (session === state) void route(state, options.route, options.card);
    }, () => show(state, 'hall', errorPanel(messageFor(), { retry: start, close: () => leaveMode() })));
    await start();
    return session === state;
}

export async function close() {
    const state = session;
    if (!state) return true;
    syncSetupLink(state, null);
    session = null;
    state.generation += 1;
    state.controller.abort();
    state.table?.destroy();
    state.table = null;
    for (const dispose of state.cleanup.splice(0)) {
        try {
            dispose();
        } catch (error) {
            console.warn('Boxes & Kitties cleanup:', error);
        }
    }
    state.root.remove();
    document.getElementById('bk-look-custom')?.remove();
    document.getElementById('bk-dialogue-colours')?.remove();
    if (state.sheld) state.sheld.inert = false;
    document.body.classList.remove('bk-open', 'bk-at-table');
    delete globalThis.NeconyanBoxesAndKitties;
    return true;
}

export function isBusy() {
    return Boolean(session?.busy);
}
