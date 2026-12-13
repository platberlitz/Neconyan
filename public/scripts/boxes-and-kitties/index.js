import { loadStylesheetAsync } from '../dynamic-styles.js';
import { registerBackgroundMemoryHandler } from '../background-memory-saver.js';
import { POPUP_RESULT, POPUP_TYPE, callGenericPopup } from '../popup.js';
import { createApi } from './api.js';
import { applyLook, button, clear, h, heading, icon, lookCss } from './ui.js';
import { renderHall } from './views/hall.js';
import { cleanRoute, isCampaignId } from './shared/ids.js';
import { PERF_STORAGE_KEY, UI_DEVICE_STORAGE_KEY, autoPerf, craftFor, normalisePerf } from './shared/craft.js';

const STYLESHEET_HREF = 'css/neconyan-boxes-and-kitties.css?v=20261213-bk-v4-complete';
const PANELS_STYLESHEET_HREF = 'css/neconyan-boxes-and-kitties-panels.css?v=20261213-bk-v4-complete';
const LAYOUTS_STYLESHEET_HREF = 'css/neconyan-boxes-and-kitties-layouts.css?v=20261213-bk-v4-complete';
const STUDIO_STYLESHEET_HREF = 'css/neconyan-boxes-and-kitties-studio.css?v=20261213-bk-v4-complete';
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
});

let session = null;

function isKittyless() {
    return document.documentElement.dataset.sbKittyless === 'true';
}

function placeBeforeCustomStyle(node) {
    const custom = document.getElementById('custom-style');
    if (custom?.parentNode) {
        if (node.nextSibling !== custom) custom.before(node);
    } else if (!node.isConnected) {
        document.head.append(node);
    }
}

function ensureStyles() {
    const loading = loadStylesheetAsync(STYLESHEET_HREF, { id: 'bk-stylesheet', priority: 'high' });
    const panelsLoading = loadStylesheetAsync(PANELS_STYLESHEET_HREF, { id: 'bk-panels-stylesheet', priority: 'high' });
    const layoutsLoading = loadStylesheetAsync(LAYOUTS_STYLESHEET_HREF, { id: 'bk-layouts-stylesheet', priority: 'high' });
    const link = document.getElementById('bk-stylesheet');
    if (link) placeBeforeCustomStyle(link);
    const panelsLink = document.getElementById('bk-panels-stylesheet');
    if (panelsLink) placeBeforeCustomStyle(panelsLink);
    const layoutsLink = document.getElementById('bk-layouts-stylesheet');
    if (layoutsLink) placeBeforeCustomStyle(layoutsLink);
    const studioLink = document.getElementById('bk-studio-stylesheet');
    if (studioLink) placeBeforeCustomStyle(studioLink);
    let vars = document.getElementById('bk-ui-vars');
    if (!vars) {
        vars = document.createElement('style');
        vars.id = 'bk-ui-vars';
    }
    placeBeforeCustomStyle(vars);
    return Promise.all([loading, panelsLoading, layoutsLoading]);
}

function ensureStudioStyles() {
    const loading = loadStylesheetAsync(STUDIO_STYLESHEET_HREF, { id: 'bk-studio-stylesheet', priority: 'high' });
    const studioLink = document.getElementById('bk-studio-stylesheet');
    const vars = document.getElementById('bk-ui-vars');
    if (studioLink) {
        if (vars?.parentNode) {
            if (studioLink.nextSibling !== vars) vars.before(studioLink);
        } else {
            placeBeforeCustomStyle(studioLink);
        }
    }
    return loading;
}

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

function readDeviceLook() {
    try {
        const stored = JSON.parse(localStorage.getItem(UI_DEVICE_STORAGE_KEY) || 'null');
        return stored && typeof stored === 'object' && stored.ui ? stored.ui : null;
    } catch {
        return null;
    }
}

function reducedMotion() {
    return document.body.classList.contains('reduced-motion') || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// Draw order: hard locks, then reduced motion and perf caps, then look, then preset.
function drawLook(state) {
    const schema = state.look.schema;
    if (!schema) return;
    const ui = schema.safeUi(state.look.device ?? state.look.ui);
    const device = state.root.dataset.bkDevice === 'phone' ? 'phone' : 'desktop';
    const activePreset = schema.presetForDevice(ui, device);
    const { values, capped } = schema.applyPerfCaps(schema.resolveUi(ui, { device }), {
        perf: state.root.dataset.bkPerf,
        reducedMotion: reducedMotion(),
        phone: device === 'phone',
    });
    state.look.drawn = { preset: activePreset, device, values, capped };
    applyLook(state.root, values, activePreset);
    writeUiVars(state);
    state.table?.setFlow?.(values.type?.flow || 'pages');
    state.table?.setLayout?.({ preset: activePreset, device, flow: values.type?.flow || 'pages' });
}

async function loadLook(state) {
    try {
        const [schema, settings] = await Promise.all([
            import('./shared/ui-schema.js'),
            state.api.settings().catch(() => null),
        ]);
        state.look.schema = schema;
        state.look.revision = settings?.revision ?? 0;
        state.look.values = settings?.values ?? null;
        state.look.ui = schema.safeUi(settings?.ui);
        const device = readDeviceLook();
        state.look.device = device ? schema.safeUi(device) : null;
        drawLook(state);
    } catch (error) {
        if (error?.name !== 'AbortError') console.warn('Boxes & Kitties look did not load.', error);
    }
}

// Table Studio saves through here so every view redraws from one place.
function lookControls(state) {
    return {
        get: () => ({ ...state.look }),
        draw: ({ ui, device }) => {
            if (device !== undefined) state.look.device = device;
            if (ui !== undefined) state.look.ui = ui;
            try {
                if (state.look.device) localStorage.setItem(UI_DEVICE_STORAGE_KEY, JSON.stringify({ ui: state.look.device }));
                else localStorage.removeItem(UI_DEVICE_STORAGE_KEY);
            } catch {
                /* Private windows can refuse storage; the look still draws for this visit. */
            }
            drawLook(state);
            return state.look.drawn;
        },
        adopt: settings => {
            state.look.revision = settings.revision;
            if (settings.values) state.look.values = settings.values;
            state.look.ui = state.look.schema.safeUi(settings.ui);
            drawLook(state);
        },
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

async function confirmDialog({ title, text, ok = 'OK' }) {
    const content = h('div', { class: 'bk-confirm' }, [
        h('h3', { text: title }),
        h('p', { text }),
    ]);
    const result = await callGenericPopup(content, POPUP_TYPE.CONFIRM, '', { okButton: ok, cancelButton: 'Cancel' });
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
        reducedMotion: reducedMotion(),
        touch: Boolean(window.matchMedia?.('(pointer: coarse)')?.matches),
        narrow: Boolean(window.matchMedia?.(PHONE_QUERY)?.matches),
        deviceMemory: Number(navigator.deviceMemory) || 0,
        cores: Number(navigator.hardwareConcurrency) || 0,
    });
    return { choice: 'auto', resolved };
}

function createSession() {
    const controller = new AbortController();
    const { signal } = controller;
    const api = createApi({ signal });
    const sheld = document.getElementById('sheld');
    const initialPerf = quickPerf();
    const initialPhone = Boolean(window.matchMedia?.(PHONE_QUERY)?.matches);
    const root = h('div', {
        id: 'bk-root',
        class: 'bk-root',
        role: 'region',
        'aria-label': 'Boxes & Kitties',
        dataset: { bkView: 'hall', bkPerf: initialPerf.resolved, bkPerfChoice: initialPerf.choice, bkLayout: initialPhone ? 'phantom-stage' : 'storybook-folio', bkFlow: 'pages' },
    });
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
    const state = {
        controller,
        signal,
        api,
        root,
        sheld,
        table: null,
        busy: 0,
        generation: 0,
        cleanup: [],
        current: null,
        genre: '',
        setupUseArtPacks: null,
        look: { schema: null, revision: 0, values: null, ui: null, device: null, drawn: null },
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
    const observer = new MutationObserver(() => {
        const homeNow = document.body.classList.contains('neconyan-home-visible');
        const homeReturned = homeNow && !homeVisible;
        homeVisible = homeNow;
        if (homeReturned) {
            void close();
            return;
        }
        syncRootState(root);
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-sb-theme', 'data-sb-kittyless'] });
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

function show(state, name, element, current = {}) {
    if (session !== state) return;
    if (state.table && name !== 'table') {
        state.table.destroy();
        state.table = null;
    }
    state.current = { view: name, ...current };
    state.root.dataset.bkView = name;
    if (name !== 'table') {
        delete state.root.dataset.bkTier;
        delete state.root.dataset.bkGenre;
        setUiVars('');
    }
    const hadFocus = document.activeElement instanceof Node && state.root.contains(document.activeElement);
    clear(state.root);
    state.root.append(element);
    state.root.scrollTop = 0;
    if (hadFocus && name !== 'table') {
        const headingNode = element.querySelector('h1, h2');
        if (headingNode instanceof HTMLElement) {
            if (!headingNode.hasAttribute('tabindex')) headingNode.tabIndex = -1;
            headingNode.focus({ preventScroll: true });
        }
    }
}

async function load(state, task) {
    const generation = ++state.generation;
    if (state.current?.view !== 'table') {
        clear(state.root);
        state.root.append(skeleton());
    }
    try {
        await task(() => generation === state.generation && session === state);
    } catch (error) {
        if (error?.name === 'AbortError' || session !== state || generation !== state.generation) return;
        console.error('Boxes & Kitties:', error);
        show(state, state.current?.view || 'hall', errorPanel(messageFor(error), {
            retry: () => void load(state, task),
            close: () => leaveMode(),
        }));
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

function showHall(state) {
    return load(state, async isCurrent => {
        const [overview, archive] = await Promise.all([state.api.overview(), state.api.archive()]);
        if (!isCurrent()) return;
        show(state, 'hall', renderHall({
            overview,
            archive,
            kittyless: isKittyless(),
            actions: {
                newGame: () => void showSetup(state, overview),
                close: () => leaveMode(),
                openCampaign: id => void openCampaign(state, id),
                openChronicle: id => void openChronicle(state, id),
                removeCampaign: (campaign, trigger) => void removeCampaignAction(state, campaign, trigger),
                studio: () => void showStudio(state, {}),
                artPacks: () => void showArtPacks(state, {}),
            },
        }));
    });
}

function showSetup(state, overview) {
    return load(state, async isCurrent => {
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
        show(state, 'setup', renderSetup({
            overview,
            rules,
            scenarios,
            genres: genres?.genres || [],
            personas,
            notes,
            lorebooks,
            settings: settings?.values || null,
            storyteller: settings,
            kittyless: isKittyless(),
            api: state.api,
            signal: state.signal,
            initialUseArtPacks: state.setupUseArtPacks,
            onUseArtPacksChange: value => { state.setupUseArtPacks = Boolean(value); },
            actions: {
                back: () => {
                    state.setupUseArtPacks = null;
                    void showHall(state);
                },
                artPacks: chapter => void showArtPacks(state, { setup: true, highlightChapter: chapter || '' }),
                assetStudio: () => void showAssetStudio(state, { setup: true }),
                begin: async body => {
                    setBusy(state, true);
                    try {
                        const result = await state.api.begin(body);
                        state.setupUseArtPacks = null;
                        await showTable(state, result.campaign);
                    } finally {
                        setBusy(state, false);
                    }
                },
                beginDraft: async (scenarioId, body, onProgress) => {
                    setBusy(state, true);
                    try {
                        const result = await beginThroughDraft(state, scenarioId, body, onProgress);
                        state.setupUseArtPacks = null;
                        if (session === state) await showTable(state, result.campaign);
                    } finally {
                        setBusy(state, false);
                    }
                },
                beginSurprise: async (draftId, body, onProgress) => {
                    setBusy(state, true);
                    try {
                        const result = await waitAndBegin(state, await state.api.draft(draftId), body, onProgress);
                        state.setupUseArtPacks = null;
                        if (session === state) await showTable(state, result.campaign);
                    } finally {
                        setBusy(state, false);
                    }
                },
            },
        }));
    });
}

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

// A scenario without a ready world goes through a setup draft: the server writes
// the world in the background, then the campaign begins from that draft.
async function beginThroughDraft(state, scenarioId, body, onProgress) {
    return waitAndBegin(state, await state.api.createDraft({ scenarioId }), body, onProgress);
}

async function waitAndBegin(state, start, body, onProgress) {
    let view = start;
    const id = view.draft.id;
    if (!view.draft.worldReady) {
        view = await state.api.requestWorld(id, { revision: view.draft.revision });
        // A failed job still settles a stock world, so only a missing job stops the wait.
        let missing = 0;
        while (!view.draft.worldReady) {
            onProgress?.(view.job?.progress || null);
            missing = view.job ? 0 : missing + 1;
            if (missing > 3) throw new Error('The world could not be written. Try again.');
            await pause(WORLD_POLL_MS, state.signal);
            view = await state.api.draft(id);
        }
    }
    onProgress?.({ stage: 'done' });
    return state.api.beginDraft(id, { revision: view.draft.revision, ...body });
}

async function showTable(state, view) {
    const { createTable } = await import('./views/table.js');
    if (session !== state) return;
    const table = createTable({
        api: state.api,
        view,
        kittyless: isKittyless(),
        perf: state.root.dataset.bkPerf,
        flow: state.look?.drawn?.values?.type?.flow || state.root.dataset.bkFlow || 'pages',
        setBusy: value => setBusy(state, value),
        actions: {
            back: () => void showHall(state),
            sealed: id => void showEnding(state, id),
            confirm: confirmDialog,
            studio: focus => void showStudio(state, { campaignId: view.id, focus: typeof focus === 'string' ? focus : '' }),
            artPacks: chapter => void showArtPacks(state, { campaignId: view.id, highlightChapter: chapter || '' }),
            assetStudio: () => void showAssetStudio(state, { campaignId: view.id }),
        },
    });
    show(state, 'table', table.element, { campaignId: view.id });
    state.table = table;
    state.root.dataset.bkTier = view.frozen?.tier || '';
    state.root.dataset.bkGenre = view.frozen?.genre || '';
    setUiVars(view.frozen?.genre || '');
}

function openCampaign(state, id) {
    return load(state, async isCurrent => {
        try {
            const view = await state.api.campaign(id);
            if (!isCurrent()) return;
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
            },
        }), { campaignId: id });
    });
}

function openChronicle(state, id, known = null) {
    return load(state, async isCurrent => {
        const [{ renderChronicle }, result] = await Promise.all([
            import('./views/chronicle.js'),
            known ? Promise.resolve(known) : state.api.chronicle(id),
        ]);
        if (!isCurrent()) return;
        show(state, 'chronicle', renderChronicle({
            result,
            campaignId: id,
            api: state.api,
            kittyless: isKittyless(),
            signal: state.signal,
            actions: {
                back: () => void showHall(state),
                remove: (campaign, trigger) => void removeCampaignAction(state, campaign, trigger),
            },
        }), { campaignId: id });
    });
}

function showStudio(state, from) {
    return load(state, async isCurrent => {
        const [{ renderTableStudio }, webSearchStatus] = await Promise.all([
            import('./views/table-studio.js'),
            state.api.webSearch().catch(() => null),
            ensureStudioStyles(),
        ]);
        if (!state.look.schema) await loadLook(state);
        if (!isCurrent()) return;
        const studio = await renderTableStudio({
            api: state.api,
            look: lookControls(state),
            webSearchStatus,
            campaignId: from.campaignId || '',
            perf: state.root.dataset.bkPerf,
            kittyless: isKittyless(),
            signal: state.signal,
            focus: from.focus || '',
            actions: {
                back: () => void (from.campaignId ? openCampaign(state, from.campaignId) : showHall(state)),
                artPacks: () => void showArtPacks(state, { studio: true, campaignId: from.campaignId || '' }),
                assetStudio: () => void showAssetStudio(state, { studio: true, campaignId: from.campaignId || '' }),
                confirm: confirmDialog,
            },
        });
        if (!isCurrent()) return;
        show(state, 'studio', studio);
    });
}

function showArtPacks(state, from = {}) {
    return load(state, async isCurrent => {
        const [{ renderArtPacks }, initial] = await Promise.all([
            import('./views/art-packs.js'),
            state.api.artPacks(),
        ]);
        if (!isCurrent()) return;
        show(state, 'art-packs', renderArtPacks({
            initial,
            api: state.api,
            highlightChapter: from.highlightChapter || '',
            actions: {
                back: () => {
                    if (from.assetStudio) return void showAssetStudio(state, { campaignId: from.campaignId || '', studio: from.studio, setup: from.setup });
                    if (from.studio) return void showStudio(state, { campaignId: from.campaignId || '' });
                    if (from.setup) return void state.api.overview().then(overview => showSetup(state, overview));
                    if (from.campaignId) return void openCampaign(state, from.campaignId);
                    return void showHall(state);
                },
            },
        }));
    });
}

function showAssetStudio(state, from = {}) {
    return load(state, async isCurrent => {
        const [{ renderAssetStudio }, initial, qigStatus] = await Promise.all([
            import('./views/asset-studio.js'),
            from.campaignId ? state.api.campaignAssets(from.campaignId) : Promise.resolve(null),
            from.campaignId ? Promise.resolve(null) : state.api.qigStatus().catch(() => null),
            ensureStudioStyles(),
        ]);
        if (!isCurrent()) return;
        show(state, 'asset-studio', renderAssetStudio({
            campaignId: from.campaignId || '',
            initial,
            qigStatus,
            api: state.api,
            actions: {
                back: () => {
                    if (from.studio) return void showStudio(state, { campaignId: from.campaignId || '' });
                    if (from.setup) return void state.api.overview().then(overview => showSetup(state, overview));
                    if (from.campaignId) return void openCampaign(state, from.campaignId);
                    return void showHall(state);
                },
                artPacks: chapter => void showArtPacks(state, {
                    assetStudio: true,
                    campaignId: from.campaignId || '',
                    studio: Boolean(from.studio),
                    setup: Boolean(from.setup),
                    highlightChapter: chapter || '',
                }),
            },
        }), { campaignId: from.campaignId || '' });
    });
}

function route(state, value) {
    const { campaign, chronicle } = cleanRoute(value);
    if (campaign && isCampaignId(campaign)) return openCampaign(state, campaign);
    if (chronicle) return openChronicle(state, chronicle);
    return showHall(state);
}

export async function open(options = {}) {
    if (session) {
        if (options.route) await route(session, options.route);
        return true;
    }
    const state = createSession();
    session = state;
    globalThis.NeconyanBoxesAndKitties = Object.freeze({ isBusy: () => Boolean(session?.busy) });

    state.root.append(skeleton());
    document.body.append(state.root);
    document.body.classList.add('bk-open');
    if (state.sheld) state.sheld.inert = true;

    const look = loadLook(state);
    try {
        await ensureStyles();
    } catch (error) {
        console.warn('Boxes & Kitties styles did not load.', error);
    }
    await look;
    if (session !== state) return false;
    void route(state, options.route);
    return true;
}

export async function close() {
    const state = session;
    if (!state) return true;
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
    if (state.sheld) state.sheld.inert = false;
    document.body.classList.remove('bk-open');
    delete globalThis.NeconyanBoxesAndKitties;
    return true;
}

export function isBusy() {
    return Boolean(session?.busy);
}
