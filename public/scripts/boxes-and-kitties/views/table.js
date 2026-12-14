import { button, clear, h, icon, sectionTitle } from '../ui.js';
import { followCampaign, isWaiting } from '../session.js';
import { plaque } from '../components/plaque.js';
import { distinctSprites, expressionFor, gmName, spriteFor } from '../shared/gm-face.js';
import { personaNameOf, personaPortraitOf, personaSpriteArtOf, stageActorsForBeat } from '../shared/beats.js';
import { setImageSource } from '../../loaded-images.js';
import { createStoryPages } from './story-pages.js';
import {
    choiceCountLabel,
    chosenChoice,
    clockLine,
    rerollLabel,
    rulingSummary,
    tierDisplayLabel,
} from '../shared/labels.js';

const TABS = Object.freeze([
    { id: 'story', label: 'Story', icon: 'fa-book-open' },
    { id: 'sheet', label: 'Sheet', icon: 'fa-user' },
    { id: 'journal', label: 'Journal', icon: 'fa-feather' },
]);

function namesFor(view) {
    const names = {};
    for (const item of view.state?.sheet?.inventory || []) names[item.key] = item.name;
    for (const npc of view.state?.npcs || []) names[npc.id] = npc.name;
    return names;
}

function speakerFor(view) {
    return view.persona?.name || view.state?.sheet?.name || '';
}

function latestTurn(view) {
    const turns = Array.isArray(view.state?.turns) ? view.state.turns : [];
    return turns.reduce((last, turn) => (Number(turn.n) > Number(last?.n || 0) ? turn : last), null);
}

function inBattle(state) {
    return state?.mode === 'battle' && state.battle ? state.battle : null;
}

function clockUrgent(clock) {
    const max = Number(clock?.max) || 0;
    return max > 0 && (Number(clock?.now) || 0) >= max * 0.75;
}

export function createTable({ api, view: firstView, kittyless = false, perf = 'balanced', flow = 'pages', setBusy, actions }) {
    let view = firstView;
    let currentPerf = perf || 'balanced';
    let currentFlow = flow === 'scroll' ? 'scroll' : 'pages';
    let scrollModule = null;
    let scrollLoading = null;
    let activeBeatExpression = '';
    let pendingRuling = null;
    let rolledShown = null;
    let lastSetKey = '';
    let confirmId = '';
    let sealed = false;
    let destroyed = false;
    let actBreak = null;
    let actBreakKey = '';
    let stances = {};
    let stanceKey = '';
    let battleView = null;
    let battleLoading = null;
    let sheetChoice = 'battle';
    let tab = 'story';
    let follower = null;
    let liveProgress = firstView?.storyteller?.progress || null;
    let submittingFreeAction = false;
    let workingCard = null;
    let announcedTurn = Number(latestTurn(firstView)?.n) || 0;
    let checksOn = null;
    // J13: with a Decision role, a drafted line gets a gentle nudge. It never stops the line.
    async function checkLine(spoken) {
        checksOn ??= Promise.resolve(api.settings?.())
            .then(settings => (settings?.values?.decision?.source ?? 'off') !== 'off')
            .catch(() => false);
        if (!(await checksOn) || view.state.phase !== 'awaiting-choice') return null;
        return api.sayCheck(view.id, { seq: view.state.seq, say: spoken });
    }
    const bkRoot = document.getElementById('bk-root');
    let composer = null;
    let composerLoading = null;

    function ensureComposer(after) {
        if (composer) {
            after?.(composer);
            return Promise.resolve(composer);
        }
        composerLoading ??= import('../components/action-composer.js').then(({ createTableComposer }) => {
            if (destroyed) return null;
            composer = createTableComposer({
                root: bkRoot,
                checkSpeech: checkLine,
                onSubmitFreeAction: text => chooseFreeAction(text),
                onChange: () => renderChoices(),
            });
            composer.setBusy(submittingFreeAction);
            renderChoices();
            return composer;
        }).catch(() => {
            composerLoading = null;
            return null;
        });
        if (after) {
            composerLoading.then(loaded => {
                if (loaded && !destroyed) after(loaded);
            });
        }
        return composerLoading;
    }

    function fallbackPillControls({ disabled = false } = {}) {
        const isPhone = bkRoot?.dataset.bkDevice === 'phone';
        const speechHidden = bkRoot?.dataset.bkSpeech === 'hidden';
        if (isPhone) {
            return [button(speechHidden ? 'Own action' : 'Act or speak', {
                iconName: 'fa-feather-pointed',
                className: speechHidden ? 'bk-act-speak-pill' : 'bk-act-speak-pill bk-say-pill',
                disabled,
                onclick: () => ensureComposer(loaded => loaded.openAction({ disabled })),
            })];
        }
        if (bkRoot?.dataset.bkFreeAction === 'bar' || bkRoot?.dataset.bkSpeech === 'bar') {
            ensureComposer();
        }
        const controls = [];
        if (bkRoot?.dataset.bkFreeAction === 'bar') {
            controls.push(h('div', { class: 'bk-free-action-bar', 'aria-busy': 'true' }, [
                h('span', { class: 'bk-free-action-input bk-quiet', text: 'Describe your own move...' }),
            ]));
        } else {
            controls.push(button('Own action', {
                iconName: 'fa-feather-pointed',
                className: 'bk-free-action-pill',
                disabled,
                onclick: () => ensureComposer(loaded => loaded.openAction({ disabled })),
            }));
        }
        if (!speechHidden && bkRoot?.dataset.bkSpeech !== 'bar') {
            controls.push(button('Add a spoken line', {
                iconName: 'fa-comment-dots',
                className: 'bk-say-pill',
                disabled,
                onclick: () => ensureComposer(loaded => loaded.openSpeech({ disabled })),
            }));
        }
        return controls;
    }

    const announcer = h('p', { class: 'bk-announce', role: 'status', 'aria-live': 'polite' });
    const topTitle = h('strong', { class: 'bk-topbar-title' });
    const topMeta = h('span', { class: 'bk-topbar-meta' });
    const topClocks = h('span', { class: 'bk-topbar-clocks', dataset: { bkWidget: 'clocks' } });
    const artBadge = h('span', { class: 'bk-badge', hidden: true, dataset: { bkArtProgress: 'true' } });
    const tierBadge = h('span', { class: 'bk-tier-badge' });
    const saveOnceItem = button('Save once', {
        iconName: 'fa-floppy-disk',
        className: 'bk-menu-item bk-menu-save-once',
        role: 'menuitem',
        onclick: async event => {
            toggleMenu(false);
            if (!actions.saveCampaign || !view.save?.canSave) return;
            const outcome = await actions.saveCampaign(view, event.currentTarget);
            if (outcome?.saved) {
                announcer.textContent = 'Save recorded. You can load it any time, even after the adventure ends.';
                await refetch();
            }
        },
    });
    const loadSaveItem = button('Load save', {
        iconName: 'fa-rotate-left',
        className: 'bk-menu-item bk-menu-load-save',
        role: 'menuitem',
        onclick: event => {
            toggleMenu(false);
            if (!actions.loadSave || !view.save?.canLoad) return;
            actions.loadSave({
                id: view.id,
                title: view.world?.title || view.title || 'Untitled',
                tier: view.frozen?.tier,
                save: view.save,
                isEnded: false,
            }, event.currentTarget);
        },
    });

    const callSide = method => (sideController ? sideController[method]() : ensureSide());
    const syncSaveMenuItems = () => callSide('syncSaveMenuItems');

    const mi = (label, iconName, cls, fn) => button(label, {
        iconName,
        className: cls ? `bk-menu-item ${cls}` : 'bk-menu-item',
        role: 'menuitem',
        onclick: () => { toggleMenu(false); fn(); },
    });
    const mp = (fn) => import('../components/models-profiles.js').then(fn);
    const say = (t) => { announcer.textContent = t; };
    const menu = h('div', { class: 'bk-menu', role: 'menu', hidden: true }, [
        actions.studio ? mi('Table Studio', 'fa-palette', 'bk-studio-open', actions.studio) : null,
        actions.assetStudio ? mi('Sprite & Background Studio', 'fa-wand-magic-sparkles', 'bk-asset-studio-open', actions.assetStudio) : null,
        actions.assetStudio && !sealed ? mi('Create Persona sprite', 'fa-user-pen', 'bk-menu-persona-sprite', () => actions.assetStudio('pc:neutral')) : null,
        !sealed ? mi('Models & profiles', 'fa-sliders', 'bk-menu-models', () => mp(m => m.openModelsProfiles({ api, onSaved: () => { checksOn = null; }, say, returnFocus: menuButton }))) : null,
        !sealed ? mi('Create scene art', 'fa-image', '', () => mp(m => m.openSceneArtDialog({ api, campaignId: view.id, say, returnFocus: menuButton }))) : null,
        actions.artPacks ? mi('Art Packs', 'fa-images', 'bk-art-open', () => actions.artPacks(view.art?.sceneBgChapter || '')) : null,
        mi('Story log', 'fa-book', 'bk-relog-menu-open', () => openStoryLog(menuButton)),
        saveOnceItem,
        loadSaveItem,
        actions.safeLook ? mi('Safe look / Reset CSS', 'fa-shield-halved', 'bk-menu-safe-look', () => {
            actions.safeLook();
            syncSafeLookControl();
            say('Switched to Safe look. Custom CSS is paused.');
        }) : null,
        button('Forfeit this campaign', {
            iconName: 'fa-flag',
            className: 'bk-menu-item bk-forfeit',
            role: 'menuitem',
            onclick: () => forfeit(),
        }),
    ]);
    const safeLookButton = actions.safeLook ? button('Safe look', {
        variant: 'menu',
        iconName: 'fa-shield-halved',
        className: 'bk-safe-look-btn',
        hidden: bkRoot?.dataset.bkCustomCss !== 'active',
        onclick: () => {
            actions.safeLook();
            syncSafeLookControl();
            announcer.textContent = 'Switched to Safe look. Custom CSS is paused.';
        },
    }) : null;
    function syncSafeLookControl() {
        if (!safeLookButton) return;
        safeLookButton.hidden = bkRoot?.dataset.bkCustomCss !== 'active';
    }
    const menuButton = button('Table menu', {
        variant: 'menu',
        iconName: 'fa-ellipsis-vertical',
        className: 'bk-icon-btn bk-menu-button',
        'aria-label': 'Table menu',
        'aria-haspopup': 'menu',
        'aria-expanded': 'false',
        onclick: () => toggleMenu(),
    });

    const topbar = h('header', { class: 'bk-topbar' }, [
        button('Back', { variant: 'menu', iconName: 'fa-arrow-left', className: 'bk-icon-btn bk-back', 'aria-label': 'Back to the Hall', onclick: () => actions.back() }),
        h('div', { class: 'bk-topbar-titles' }, [topTitle, topMeta]),
        topClocks,
        artBadge,
        safeLookButton,
        tierBadge,
        h('div', { class: 'bk-menu-wrap' }, [menuButton, menu]),
    ]);

    const strip = h('div', { class: 'bk-strip', 'aria-label': 'At a glance' });
    const stageTitle = h('h2', { class: 'bk-scene-title bk-heading' });
    const stageLocation = h('span', { class: 'bk-scene-location' });
    const gm = firstView.frozen?.gm || {};
    const faces = new Map();
    const fallbackCrestIcon = () => icon(kittyless ? 'fa-shield-halved' : 'fa-shield-cat');
    function makeFaceImage(url) {
        const image = h('img', { class: 'bk-gm-face', alt: '', decoding: 'async', draggable: 'false', hidden: true });
        if (currentPerf === 'lite') {
            image.fetchPriority = 'low';
        }
        setImageSource(image, url);
        return image;
    }
    const crestDisc = h('span', { class: 'bk-crest-disc', dataset: { bkPortrait: 'false', bkFrame: gm.frame === 'portrait' ? 'portrait' : 'sprite' } }, [fallbackCrestIcon()]);
    function preloadAllSprites() {
        const activeSprites = view.frozen?.gm?.sprites || gm.sprites;
        for (const url of distinctSprites(activeSprites)) {
            if (faces.has(url)) continue;
            if (faces.size === 0) clear(crestDisc);
            const image = makeFaceImage(url);
            faces.set(url, image);
            crestDisc.append(image);
            crestDisc.dataset.bkPortrait = 'true';
        }
    }
    preloadAllSprites();
    const stageBg = h('img', { class: 'bk-stage-bg', alt: '', decoding: 'async', draggable: 'false', hidden: true });
    if (currentPerf === 'lite') {
        stageBg.loading = 'lazy';
        stageBg.fetchPriority = 'low';
    }
    let shownStageBg = '';
    const secondaryActorImg = h('img', { class: 'bk-actor-sprite', alt: '', decoding: 'async', draggable: 'false' });
    const secondaryActorSlot = h('div', { class: 'bk-actor-slot bk-actor-secondary', dataset: { bkActorState: 'empty' }, hidden: true }, [secondaryActorImg]);
    const primaryActorImg = h('img', { class: 'bk-actor-sprite', alt: '', decoding: 'async', draggable: 'false' });
    const primaryActorSlot = h('div', { class: 'bk-actor-slot bk-actor-primary', dataset: { bkActorState: 'empty' }, hidden: true }, [primaryActorImg]);
    const stageActors = h('div', { class: 'bk-stage-actors', 'aria-hidden': 'true' }, [secondaryActorSlot, primaryActorSlot]);
    const stagePropDock = h('div', { class: 'bk-prop-dock', hidden: true });
    const dismissedPropIds = new Set();
    let stagePropMod = null;
    let stagePropLoading = null;
    let stageMotion = null;
    let stageMotionLoading = null;
    let tableMotionBaseline = true;
    let lastResolvedActors = { primary: null, secondary: null };
    const partyPips = h('div', { class: 'bk-party-pips', 'aria-hidden': 'true' });
    let activeBeat = null;
    let activePageKind = 'beat';
    let previousOtherActor = null;

    const stagePlate = h('div', { class: 'bk-plate' }, [
        stageBg,
        h('div', { class: 'bk-stage-tint', 'aria-hidden': 'true' }),
        h('div', { class: 'bk-stage-plate' }, [stageTitle, stageLocation]),
    ]);
    const stage = h('section', { class: 'bk-stage', 'aria-label': 'Scene' }, [
        stagePlate,
        stageActors,
        stagePropDock,
        partyPips,
        h('div', { class: 'bk-crest', 'aria-hidden': 'true' }, [crestDisc]),
        h('div', { class: 'bk-caption bk-gm-chip' }, [
            h('strong', { class: 'bk-gm-name', text: gmName(gm) }),
            h('span', { text: 'Game Master' }),
        ]),
    ]);
    const story = h('section', { class: 'bk-story', 'aria-label': 'Story', 'aria-live': 'polite', 'data-i18n-ignore': 'true' });
    const choicesBox = h('section', { class: 'bk-choices', id: 'bk-choices', 'aria-label': 'Choices' });
    const noticeHost = h('div', { class: 'bk-table-notice' });
    const parkedBanner = h('div', { class: 'bk-parked-banner', role: 'status', hidden: true });
    function syncParkedBanner() {
        if (sideController) {
            sideController.syncParkedBanner();
            return;
        }
        parkedBanner.hidden = !view.state?.parked;
        element.dataset.bkParked = view.state?.parked ? 'true' : 'false';
        ensureSide();
    }
    const pill = h('button', {
        type: 'button',
        class: 'bk-pill',
        hidden: true,
        onclick: () => {
            setTab('story');
            choicesBox.scrollIntoView({ block: 'start' });
            choicesBox.querySelector('.bk-plaque:not([disabled])')?.focus({ preventScroll: true });
        },
    });
    let pillWanted = false;
    let choicesInView = false;
    const syncPill = () => {
        if (currentFlow === 'pages') {
            pill.hidden = true;
            return;
        }
        pill.hidden = !pillWanted || choicesInView;
    };
    const choicesWatch = typeof IntersectionObserver === 'function'
        ? new IntersectionObserver((entries) => {
            choicesInView = entries.some(entry => entry.isIntersecting);
            syncPill();
        })
        : null;
    choicesWatch?.observe(choicesBox);
    const storyPages = createStoryPages({
        choicesBox,
        kittyless,
        onBeatChange: (beat, kind) => {
            activeBeat = beat || null;
            activePageKind = kind || 'beat';
            activeBeatExpression = beat?.role === 'gm' && beat.expression ? beat.expression : '';
            element.dataset.bkPageKind = activePageKind;
            renderGm();
        },
        onOpenLog: trigger => openStoryLog(trigger),
    });
    const battleHolder = h('div', { class: 'bk-battle-holder' });
    const manuscript = h('div', { class: 'bk-manuscript' }, [parkedBanner, story, noticeHost, currentFlow === 'scroll' ? choicesBox : null].filter(Boolean));
    const left = h('div', { class: 'bk-left bk-custom-look-scope', dataset: { bkLookScope: 'play' } }, [stage, battleHolder, manuscript]);
    const battleSideHolder = h('div', { class: 'bk-battle-side-holder' });
    const sheetHolder = h('div', { class: 'bk-sheet-holder' });
    const logTabs = h('div', { class: 'bk-gm-tabs bk-log-tabs', role: 'tablist', 'aria-label': 'Journal pages' });
    const logBody = h('div', { class: 'bk-log-body', id: 'bk-log-body', role: 'tabpanel' });
    const journal = h('section', { class: 'bk-journal', 'aria-label': 'Journal' }, [logTabs, logBody]);
    const drawerTitle = h('span', { class: 'bk-drawer-title', text: 'Sheet' });
    const drawerClose = h('button', {
        type: 'button',
        class: 'bk-drawer-close',
        'aria-label': 'Close panel',
        onclick: () => setTab('story'),
    }, [icon('fa-xmark')]);
    const drawerHeader = h('div', { class: 'bk-drawer-header' }, [drawerTitle, drawerClose]);
    const drawerScrim = h('button', {
        type: 'button',
        class: 'bk-drawer-scrim',
        'aria-label': 'Close panel',
        tabindex: '-1',
        hidden: true,
        onclick: () => setTab('story'),
    });
    const right = h('div', { class: 'bk-right' }, [
        drawerHeader,
        h('div', { class: 'bk-right-inner' }, [battleSideHolder, sheetHolder, journal]),
    ]);
    const folio = h('main', { class: 'bk-folio bk-table' }, [left, drawerScrim, right]);
    const scroller = h('div', { class: 'bk-scroll' }, [folio]);
    const tabButtons = TABS.map(item => h('button', {
        type: 'button',
        class: 'bk-tab',
        role: 'tab',
        dataset: { bkTab: item.id },
        'aria-selected': String(item.id === tab),
        onclick: () => setTab(item.id),
    }, [icon(item.icon), h('span', { text: item.label })]));
    const tabs = h('nav', { class: 'bk-tabs', role: 'tablist', 'aria-label': 'Table sections' }, tabButtons);

    const element = h('div', {
        class: 'bk-table-view',
        dataset: { bkTab: tab, bkDrawer: 'closed', bkPageKind: activePageKind },
    }, [topbar, strip, scroller, pill, tabs, announcer]);

    function setTab(id) {
        if (id === 'journal') {
            if (!sideController) ensureSide();
            else if (!sideController.hasJournalPages()) id = 'story';
        }
        tab = id;
        element.dataset.bkTab = id;
        element.dataset.bkDrawer = id === 'story' ? 'closed' : id;
        drawerScrim.hidden = id === 'story';
        drawerTitle.textContent = id === 'journal' ? 'Journal' : 'Sheet';
        for (const node of tabButtons) node.setAttribute('aria-selected', String(node.dataset.bkTab === id));
        scroller.scrollTop = 0;
        const inner = right.querySelector('.bk-right-inner');
        if (inner) inner.scrollTop = 0;
    }

    function toggleMenu(force) {
        const open = typeof force === 'boolean' ? force : menu.hidden;
        menu.hidden = !open;
        menuButton.setAttribute('aria-expanded', String(open));
        if (open) menu.querySelector('[role="menuitem"]:not([disabled]):not([hidden])')?.focus();
    }

    async function intent(run) {
        setBusy(true);
        try {
            return await run();
        } catch (error) {
            if (error?.status === 409 && error.code === 'campaign_sealed') {
                handleSealed();
                return null;
            }
            if (error?.name !== 'AbortError') {
                announcer.textContent = error?.message || 'That did not go through. Try again.';
                if (error?.body?.state) refetch();
            }
            return null;
        } finally {
            setBusy(false);
            follower?.poke();
        }
    }

    async function refetch() {
        try {
            update(await api.campaign(view.id));
        } catch (error) {
            if (error?.code === 'campaign_sealed') handleSealed();
        }
    }

    async function choose(choice) {
        if (view.state.phase !== 'awaiting-choice') return;
        if (choice.risk === 'deadly' && confirmId !== choice.id) {
            confirmId = choice.id;
            renderChoices();
            choicesBox.querySelector(`[data-choice-id="${CSS.escape(choice.id)}"]`)?.focus();
            return;
        }
        const said = composer ? composer.takeSpeech() : { ok: true, spoken: null };
        if (!said.ok) {
            announcer.textContent = said.reason;
            choicesBox.querySelector('#bk-say-input')?.focus();
            return;
        }
        confirmId = '';
        for (const node of choicesBox.querySelectorAll('.bk-plaque')) {
            const chosen = node.dataset.choiceId === choice.id;
            node.dataset.bkState = chosen ? 'chosen' : 'locked';
            node.disabled = true;
        }
        const sentSeq = view.state.seq;
        const body = { seq: sentSeq, choiceId: choice.id };
        if (said.spoken) body.say = said.spoken;
        const changed = stanceChanges();
        if (changed) body.stances = changed;
        const result = await intent(() => api.choose(view.id, body));
        if (!result) {
            renderChoices();
            return;
        }
        composer?.sent();
        if (said.spoken && view.state.seq > sentSeq) renderChoices();
        if (choice.kind === 'battle' || choice.kind === 'encounter') {
            if (result.battle?.report) announcer.textContent = result.battle.result ? `The battle is over: ${result.battle.result.replace(/-/g, ' ')}.` : 'Round resolved.';
            return;
        }
        if (result.ruling) {
            pendingRuling = { ...result.ruling, n: result.ruling.turn, chosen: choice.id, spoken: said.spoken, choiceSets: [{ choices: [choice] }] };
            announceRuling(result.ruling.turn, result.ruling, choice);
            renderStory();
        }
    }

    async function chooseFreeAction(freeActionText) {
        const { runFreeAction } = await import('./table-free-action.js');
        return runFreeAction({
            gm,
            getView: () => view,
            getComposer: () => composer,
            isSubmitting: () => submittingFreeAction,
            announce: say,
            focusSayInput: () => choicesBox.querySelector('#bk-say-input')?.focus(),
            beginSubmit: () => {
                confirmId = '';
                submittingFreeAction = true;
                composer?.setBusy(true);
                for (const node of choicesBox.querySelectorAll('.bk-plaque')) {
                    node.dataset.bkState = 'locked';
                    node.disabled = true;
                }
                liveProgress = { phase: 'calling', label: 'Weighing your move...' };
                say(liveProgress.label);
                renderChoices();
            },
            stanceChanges,
            submitIntent: (id, body) => intent(() => api.choose(id, body)),
            endSubmit: () => { submittingFreeAction = false; composer?.setBusy(false); },
            clearProgressAndRender: () => { liveProgress = null; renderChoices(); },
            setLiveProgress: next => { liveProgress = next; if (next && workingCard) workingCard.setProgress(next); },
            renderChoices,
            handleFreeActionRuling: (turnNum, rulingData, freeChoice) => {
                const alreadyShown = Number(latestTurn(view)?.n || 0) >= turnNum;
                announceRuling(turnNum, rulingData, freeChoice);
                if (!alreadyShown) { pendingRuling = rulingData; renderStory(); }
            },
        }, freeActionText);
    }

    // Only stances that differ from what each member already holds travel with the move.
    function stanceChanges() {
        const battle = view.state.mode === 'battle' ? view.state.battle : null;
        if (!battle) return null;
        const changed = {};
        for (const actor of battle.actors || []) {
            if (actor.kind !== 'member' || !stances[actor.id]) continue;
            if (stances[actor.id] !== (actor.stance || 'balanced')) changed[actor.id] = stances[actor.id];
        }
        return Object.keys(changed).length ? changed : null;
    }

    function pickStance(memberId, stance) {
        stances = { ...stances, [memberId]: stance };
        for (const node of element.querySelectorAll('.bk-stance')) {
            if (node.dataset.memberId !== memberId) continue;
            node.setAttribute('aria-pressed', String(node.dataset.stance === stance));
        }
    }

    async function reroll() {
        if (view.state.phase !== 'awaiting-choice') return;
        await intent(() => api.reroll(view.id, { seq: view.state.seq }));
    }

    async function advance({ advanceId, rest }) {
        await intent(() => api.advance(view.id, { seq: view.state.seq, advanceId, rest }));
    }

    async function setParty(active) {
        await intent(() => api.party(view.id, { seq: view.state.seq, active }));
    }

    async function resume() {
        await intent(() => api.resume(view.id, { seq: view.state.seq }));
    }

    function isOpeningWaiting(target = view) {
        const state = target?.state;
        const turns = Array.isArray(state?.turns) ? state.turns : [];
        return Boolean(target?.storyteller?.openingPending && state?.opening?.source === 'template' && !turns.length);
    }

    function canRetryOpening(target = view) {
        const state = target?.state;
        const notice = target?.storyteller?.notice;
        if (!state || state.status !== 'active') return false;
        if (state.phase !== 'awaiting-choice' || (state.turns?.length ?? 0) > 0) return false;
        if (state.opening?.source !== 'template') return false;
        if (target?.storyteller?.openingPending) return false;
        if (notice?.step !== 'opening') return false;
        return notice.reason !== 'offline_mode' && notice.reason !== 'no_connection';
    }

    async function retryOpening() {
        if (!canRetryOpening()) return;
        const result = await intent(() => api.retryOpening(view.id));
        if (result?.campaign) update(result.campaign);
    }

    async function forfeit() {
        toggleMenu(false);
        const side = sideController || await ensureSide();
        if (side && !destroyed) await side.confirmForfeit(intent);
    }

    // The ruling is said before its narration, whichever of the reply and the live update comes first.
    function announceRuling(turnNumber, ruling, choice) {
        if (!(Number(turnNumber) > announcedTurn)) return;
        announcedTurn = Number(turnNumber);
        announcer.textContent = rulingSummary(ruling, choice, namesFor(view));
    }

    function handleSealed() {
        if (sealed || destroyed) return;
        sealed = true;
        follower?.close();
        actions.sealed(view.id, view);
    }

    function renderTop() {
        const state = view.state;
        topTitle.textContent = view.world?.title || view.title || 'Boxes & Kitties';
        const round = inBattle(state) ? state.battle : null;
        topMeta.textContent = round
            ? `Act ${Number(state.act) || 1} · Round ${Number(round.round) || 1} of ${Number(round.maxRounds) || 1}`
            : `Act ${Number(state.act) || 1} · Turn ${Number(state.turn) || 1}`;
        topClocks.textContent = clockLine('Doom', state.clocks?.doom);
        topClocks.dataset.bkSurface = clockUrgent(state.clocks?.doom) ? 'true' : 'false';
        const artPending = Number(view.artJobs?.pendingCount) || 0;
        artBadge.hidden = artPending <= 0;
        artBadge.textContent = artPending > 1 ? `Drawing art (${artPending})` : 'Drawing art...';
        const continuedFromSave = Boolean(view.frozen?.origin?.continuedFromSave || view.save?.continuedFromSave);
        tierBadge.textContent = tierDisplayLabel(view.frozen?.tier, { kittyless, continuedFromSave });
        tierBadge.dataset.bkTier = view.frozen?.tier || '';
        tierBadge.dataset.bkContinued = continuedFromSave ? 'true' : 'false';
        syncSaveMenuItems();
        syncParkedBanner();
        stageTitle.textContent = state.scene?.title || view.world?.title || '';
        const location = state.scene?.locationName || view.world?.setting || '';
        stageLocation.textContent = location === stageTitle.textContent ? '' : location;
        stageLocation.hidden = !stageLocation.textContent;
        const nextBg = view.art?.sceneBg || '';
        const bgFocal = view.art?.sceneBgFocal;
        if (nextBg !== shownStageBg) {
            shownStageBg = nextBg;
            if (nextBg) {
                setImageSource(stageBg, nextBg);
                stageBg.hidden = false;
                stagePlate.dataset.bkHasArt = 'true';
            } else {
                stageBg.hidden = true;
                delete stagePlate.dataset.bkHasArt;
            }
        }
        stageBg.style.objectPosition = bgFocal && Number.isFinite(Number(bgFocal.x)) && Number.isFinite(Number(bgFocal.y))
            ? `${Math.round(Number(bgFocal.x))}% ${Math.round(Number(bgFocal.y))}%`
            : '';
    }

    function rerollControl(freeBar = null) {
        const state = view.state;
        const limits = view.frozen?.limits || {};
        const label = rerollLabel(state.choices, { tier: view.frozen?.tier, rerollsPerTurn: limits.rerollsPerTurn ?? 1 });
        const controlsDisabled = state.phase !== 'awaiting-choice' || submittingFreeAction;
        const pillList = composer
            ? composer.pillControls({ disabled: controlsDisabled })
            : fallbackPillControls({ disabled: controlsDisabled });
        if (label === 'Ironcat: no rerolls') {
            return h('div', { class: 'bk-reroll-row' }, [
                freeBar,
                ...pillList,
                h('span', { class: 'bk-badge bk-reroll-badge', text: label }),
            ].filter(Boolean));
        }
        const spent = label === 'Reroll spent' || label === 'No rerolls left';
        const control = button(label, {
            iconName: spent ? 'fa-lock' : 'fa-rotate',
            className: 'bk-reroll',
            disabled: spent || controlsDisabled,
            onclick: () => reroll(),
        });
        return h('div', { class: 'bk-reroll-row' }, [
            freeBar,
            ...pillList,
            control,
            spent && label === 'Reroll spent' ? h('p', { class: 'bk-quiet bk-reroll-note', text: 'Reroll spent. These are your choices this turn.' }) : null,
        ].filter(Boolean));
    }

    const renderStrip = () => callSide('renderStrip');

    function openStoryLog(trigger) {
        import('./relog.js').then(({ openRelog }) => {
            if (destroyed) return;
            openRelog({
                view,
                names: namesFor(view),
                kittyless,
                trigger,
                root: document.getElementById('bk-root'),
            });
        }).catch(() => {});
    }

    function loadScrollModule() {
        scrollLoading ??= import('./story-scroll.js').then(mod => {
            scrollModule = mod;
            if (!destroyed && currentFlow === 'scroll') renderStory();
            return mod;
        }).catch(() => {
            scrollLoading = null;
            return null;
        });
        return scrollLoading;
    }

    function workingLabelFor(state, openingPending) {
        if (liveProgress?.label) return liveProgress.label;
        const who = gmName(gm);
        if (openingPending) return `${who} is setting the scene`;
        if (state.phase === 'rerolling') return `${who} is dealing new choices`;
        if (state.status === 'ending' || state.phase === 'ending') return `${who} is writing the epilogue`;
        return `${who} is writing what happens next`;
    }

    async function useHouseTemplate() {
        const result = await intent(() => api.skipNarration(view.id));
        if (result?.state) update(result);
        else if (result?.view?.state) update(result.view);
    }

    let workingModule = null;
    let workingLoading = null;
    let liveStory = null;
    let liveStoryLoading = null;
    const liveQueue = [];
    let liveProp = null;

    const isStoryWaiting = (t = view) => Boolean(t?.state && (isOpeningWaiting(t) || t.state.phase === 'narrating' || t.state.status === 'ending' || t.state.phase === 'ending'));

    function pushLiveStoryEvent(event) {
        if (destroyed || !event) return;
        if (!isStoryWaiting() && event.type === 'story-snapshot' && !event.beats?.length) return;
        if (!liveStory) {
            if (liveQueue.length >= 200) liveQueue.shift();
            liveQueue.push(event);
            if (!liveStoryLoading) {
                liveStoryLoading = import('../components/live-story.js').then(({ createLiveStoryController }) => {
                    liveStoryLoading = null;
                    if (destroyed) return;
                    liveStory = createLiveStoryController({
                        getView: () => view,
                        kittyless,
                        onChange: ({ structural }) => {
                            if (destroyed || !isStoryWaiting()) return;
                            if (structural) renderStory();
                            const nextBeat = liveStory.stageBeat(currentFlow, activeBeat, activePageKind);
                            if (nextBeat) {
                                activeBeat = nextBeat;
                                activePageKind = 'beat';
                                activeBeatExpression = nextBeat.role === 'gm' && nextBeat.expression ? nextBeat.expression : '';
                                renderGm();
                            }
                        },
                        onProp: nextProp => { if (!destroyed) { liveProp = nextProp || null; renderStageProp(); } },
                    });
                    if (!isStoryWaiting()) { liveQueue.length = 0; return; }
                    for (const item of liveQueue.splice(0, liveQueue.length)) pushLiveStoryEvent(item);
                }).catch(() => { liveStoryLoading = null; });
            }
            return;
        }
        const pin = currentFlow === 'scroll' && (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 48);
        liveStory.apply(event);
        if (pin) scroller.scrollTop = scroller.scrollHeight;
    }

    function loadWorkingModule() {
        if (workingModule || workingLoading) return;
        workingLoading = import('../components/working.js').then(mod => {
            workingModule = mod;
            workingLoading = null;
            if (!destroyed) renderStory();
        }).catch(error => {
            workingLoading = null;
            console.error('Boxes & Kitties working card:', error);
        });
    }

    function syncWorkingCard() {
        const state = view.state;
        const openingPending = isOpeningWaiting();
        const waiting = openingPending
            || state.phase === 'narrating'
            || state.phase === 'rerolling'
            || state.status === 'ending'
            || state.phase === 'ending';
        if (!waiting) {
            if (workingCard) {
                workingCard.destroy();
                workingCard = null;
            }
            liveProgress = null;
            return null;
        }
        if (!workingModule) {
            loadWorkingModule();
            const fallback = h('div', { class: 'bk-working', text: workingLabelFor(state, openingPending) });
            if (openingPending) fallback.dataset.bkOpeningPending = 'true';
            return fallback;
        }
        if (!workingCard) {
            workingCard = workingModule.createWorkingCard({
                label: workingLabelFor(state, openingPending),
                gm,
                kittyless,
                onTemplate: () => useHouseTemplate(),
            });
        }
        if (openingPending) workingCard.element.dataset.bkOpeningPending = 'true';
        else delete workingCard.element.dataset.bkOpeningPending;
        if (liveProgress) workingCard.setProgress(liveProgress);
        else workingCard.setLabel(workingLabelFor(state, openingPending));
        return workingCard.element;
    }

    function setProgress(progress) {
        if (destroyed) return;
        liveProgress = progress && typeof progress === 'object' ? progress : null;
        if (workingCard && liveProgress) workingCard.setProgress(liveProgress);
    }

    function renderStory() {
        const turns = Array.isArray(view.state.turns) ? view.state.turns : [];
        if (pendingRuling && turns.some(turn => turn.n === pendingRuling.n)) pendingRuling = null;
        const shared = {
            view,
            names: namesFor(view),
            pendingRuling,
            rolledShown,
            setRolledShown: n => { rolledShown = n; },
            clearPending: () => { pendingRuling = null; },
            battleView,
            isOpeningWaiting: isOpeningWaiting(),
            workingNode: syncWorkingCard(),
            liveStory: isStoryWaiting() && liveStory?.hasBeats() ? liveStory : null,
        };
        if (currentFlow === 'scroll') {
            if (choicesBox.parentNode !== manuscript) manuscript.append(choicesBox);
            if (!scrollModule) { loadScrollModule(); return; }
            scrollModule.renderScrollStory({ ...shared, story, speaker: speakerFor(view), scroller, kittyless });
            return;
        }
        if (storyPages.element.parentNode !== story) {
            clear(story);
            story.append(storyPages.element);
        }
        storyPages.render({ ...shared, hasChoices: choicesBox.childNodes.length > 0 });
    }

    function renderChoices() {
        const state = view.state;
        const offered = state.phase === 'awaiting-choice' ? (state.choices?.offered || []) : [];
        const sayFocused = document.activeElement?.id === 'bk-say-input';
        const freeFocused = document.activeElement?.id === 'bk-free-action-input';
        pillWanted = false;
        syncPill();
        if (state.phase === 'awaiting-advance') {
            renderActBreak();
            return;
        }
        actBreak = null;
        actBreakKey = '';
        clear(choicesBox);
        if (isOpeningWaiting()) return;
        if (state.phase === 'paused-error') {
            choicesBox.append(
                h('p', { class: 'bk-quiet', text: 'The Game Master stopped mid-sentence. Your roll is safe.' }),
                button('Try again', { variant: 'primary', iconName: 'fa-rotate-right', className: 'bk-resume', onclick: () => resume() }),
            );
            return;
        }
        const battle = inBattle(state);
        if (!offered.length) return;
        const setKey = `${state.seq}:${state.choices?.set}`;
        const plaques = offered.map((choice, index) => {
            const node = plaque(choice, { state: submittingFreeAction ? 'locked' : 'rest', onChoose: () => choose(choice) });
            node.dataset.bkChoiceIndex = String(index + 1);
            if (submittingFreeAction) node.disabled = true;
            if (confirmId === choice.id) {
                node.dataset.bkConfirm = 'true';
                node.append(h('span', { class: 'bk-confirm-note', text: 'Deadly. Choose it again to confirm.' }));
            }
            return node;
        });
        const deck = battle && battleView
            ? battleView.deck(view, offered.map((choice, index) => ({ choice, node: plaques[index] })), setKey)
            : [h('div', { class: 'bk-plaques', role: 'group', 'aria-label': battle ? 'Battle moves' : 'Choices' }, plaques)];
        const encounter = !battle && state.choices?.encounter
            ? h('div', { class: 'bk-encounter' }, [
                h('p', { class: 'bk-quiet', text: 'Or stand and fight. The battle runs until one side gives way.' }),
                plaque(state.choices.encounter, { state: submittingFreeAction ? 'locked' : 'rest', onChoose: () => choose(state.choices.encounter) }),
            ])
            : null;
        const freeBar = composer?.barControl({ disabled: state.phase !== 'awaiting-choice' || submittingFreeAction }) || null;
        const speechChip = composer?.speechChip() || null;
        const liveStatus = submittingFreeAction
            ? h('p', { class: 'bk-free-action-status', role: 'status', 'aria-live': 'polite', text: liveProgress?.label || 'Weighing your move...' })
            : null;
        choicesBox.append(...(battle
            ? [h('div', { class: 'bk-deck-head' }, [sectionTitle('Your move'), rerollControl(freeBar)]), speechChip, liveStatus, ...deck]
            : [sectionTitle('What do you do?'), rerollControl(freeBar), speechChip, liveStatus, ...deck, encounter]
        ).filter(Boolean));
        pillWanted = true;
        syncPill();
        pill.textContent = choiceCountLabel(offered.length);
        if (sayFocused) choicesBox.querySelector('#bk-say-input')?.focus({ preventScroll: true });
        else if (freeFocused) choicesBox.querySelector('#bk-free-action-input')?.focus({ preventScroll: true });
        if (setKey !== lastSetKey) {
            lastSetKey = setKey;
            confirmId = '';
            const active = document.activeElement;
            const allowFocus = currentFlow !== 'pages' || storyPages.isOnChoicesPage();
            if (allowFocus && (!active || active === document.body || element.contains(active))) {
                (choicesBox.querySelector('.bk-act-speak-pill:not([disabled]), .bk-free-action-pill:not([disabled])')
                    || choicesBox.querySelector('.bk-plaques .bk-plaque:not([disabled])'))?.focus({ preventScroll: true });
            }
        }
    }

    async function renderActBreak() {
        const key = `${view.state.seq}:${view.state.advance?.act}`;
        if (actBreak && actBreakKey === key) return;
        actBreakKey = key;
        const [{ renderActBreak: draw }, { partyPicker }] = await Promise.all([
            import('./act-break.js'),
            import('../components/party.js'),
        ]);
        if (destroyed || actBreakKey !== key || view.state.phase !== 'awaiting-advance') return;
        clear(choicesBox);
        actBreak = draw(view, { onAdvance: advance, onParty: setParty, partyPicker });
        choicesBox.append(actBreak);
        if (currentFlow === 'pages') renderStory();
    }

    let sideController = null;
    let sideLoading = null;

    function ensureSide() {
        if (sideController) return Promise.resolve(sideController);
        sideLoading ??= import('./table-side.js').then(({ createTableSide }) => {
            if (destroyed) return null;
            sideController = createTableSide({
                strip,
                sheetHolder,
                journal,
                logTabs,
                logBody,
                tabButtons,
                partyPips,
                noticeHost,
                parkedBanner,
                saveOnceItem,
                loadSaveItem,
                tableElement: element,
                gm,
                kittyless,
                api,
                actions,
                getView: () => view,
                getTab: () => tab,
                getBattleView: () => battleView,
                isDestroyed: () => destroyed,
                canRetryOpening,
                onRetryOpening: retryOpening,
                onShowSheet: showSheet,
                onSetTab: setTab,
                onRefetch: refetch,
            });
            sideController.renderSide();
            sideController.renderStrip();
            sideController.renderPartyPips();
            sideController.renderNotice();
            sideController.syncSaveMenuItems();
            sideController.syncParkedBanner();
            return sideController;
        }).catch(() => {
            sideLoading = null;
            return null;
        });
        return sideLoading;
    }

    const renderSide = () => callSide('renderSide');
    const renderPartyPips = () => callSide('renderPartyPips');
    const renderNotice = () => callSide('renderNotice');

    // Section 8.20: while a battle runs, the lazy battle view takes the plate, the sheet and the deck.
    function loadBattleView() {
        battleLoading ??= import('./battle.js').then(({ createBattleView }) => {
            if (destroyed) return;
            battleView = createBattleView({ kittyless, onStance: pickStance, onSheet: () => showSheet('campaign') });
            battleHolder.append(battleView.stage);
            battleSideHolder.append(battleView.side);
            if (inBattle(view.state)) {
                renderBattle();
                renderChoices();
                renderStory();
                renderSide();
            }
        }).catch(() => {
            battleLoading = null;
        });
        return battleLoading;
    }

    function showSheet(which) {
        sheetChoice = which;
        element.dataset.bkSheet = which;
        element.querySelector(which === 'campaign' ? '.bk-sheet-holder .bk-sheet-switch' : '.bk-battle-sheet .bk-sheet-switch')?.focus({ preventScroll: true });
    }

    function renderBattle() {
        const state = view.state;
        const battle = inBattle(state);
        const mode = battle ? 'battle' : 'exploration';
        element.dataset.bkMode = mode;
        const root = document.getElementById('bk-root');
        if (root) root.dataset.bkMode = mode;
        const roundKey = battle ? `${battle.encounterId}:${battle.round}` : '';
        if (roundKey !== stanceKey) {
            stanceKey = roundKey;
            stances = {};
        }
        if (!battle) {
            sheetChoice = 'battle';
            delete element.dataset.bkSheet;
            battleView?.close();
            return;
        }
        if (!battleView) {
            element.dataset.bkSheet = 'campaign';
            loadBattleView();
            return;
        }
        element.dataset.bkSheet = sheetChoice;
        battleView.update(view, { stances, choosing: state.phase === 'awaiting-choice' });
    }

    function applyActorSlot(slot, img, actor) {
        if (!actor?.portraitUrl) {
            slot.hidden = true;
            slot.dataset.bkActorState = 'empty';
            slot.dataset.bkDimmed = 'false';
            delete slot.dataset.bkRole;
            delete slot.dataset.bkKind;
            delete slot.dataset.bkSpeaker;
            delete slot.dataset.bkPersonaActor;
            return;
        }
        setImageSource(img, actor.portraitUrl);
        slot.hidden = false;
        slot.dataset.bkActorState = actor.state || 'active';
        slot.dataset.bkDimmed = actor.state === 'dimmed' ? 'true' : 'false';
        slot.dataset.bkRole = actor.role || 'gm';
        slot.dataset.bkKind = (actor.isCatArt || actor.isSpriteArt) ? 'sprite' : 'portrait';
        slot.dataset.bkSpeaker = actor.id || actor.role || 'gm';
        if (actor.role === 'player') slot.dataset.bkPersonaActor = 'true';
        else delete slot.dataset.bkPersonaActor;
    }

    function renderStageActors(gmUrl, expression) {
        const personaMode = bkRoot?.dataset.bkPersona || 'auto';
        const pictureless = bkRoot?.dataset.bkPictureless === 'true';
        const layout = element.dataset.bkLayout || bkRoot?.dataset.bkLayout || '';
        const pcExpr = activeBeat?.role === 'player' ? (activeBeat.expression || 'neutral') : 'neutral';
        const pcSprite = personaSpriteArtOf(view, pcExpr);
        const pcUrl = pcSprite || personaPortraitOf(view);
        const resolved = stageActorsForBeat(activeBeat, {
            gm: {
                name: gmName(gm),
                portraitUrl: gmUrl || '',
                isCatArt: gm.frame !== 'portrait',
                expression,
            },
            persona: pcUrl ? {
                name: personaNameOf(view),
                portraitUrl: pcUrl,
                isSpriteArt: Boolean(pcSprite),
                expression: pcExpr,
            } : null,
            previousOther: previousOtherActor,
            pageKind: activePageKind,
            kittyless,
            personaMode,
            pictureless,
            layout,
        });
        previousOtherActor = resolved.nextOther;
        lastResolvedActors = { primary: resolved.primary || null, secondary: resolved.secondary || null };
        applyActorSlot(primaryActorSlot, primaryActorImg, resolved.primary);
        applyActorSlot(secondaryActorSlot, secondaryActorImg, resolved.secondary);
        stage.dataset.bkHasPrimaryActor = resolved.primary ? 'true' : 'false';
        stage.dataset.bkHasSecondaryActor = resolved.secondary ? 'true' : 'false';
        stageActors.dataset.bkDuo = (resolved.primary && resolved.secondary) ? 'true' : 'false';
        stage.dataset.bkActorRole = resolved.primary?.role || '';
        stage.dataset.bkPersonaVisible = (resolved.primary?.role === 'player' || resolved.secondary?.role === 'player') ? 'true' : 'false';
        syncStageMotion();
    }

    function syncStageMotion(isHistory = false) {
        const activeCueEl = story.querySelector('.bk-bubble[data-bk-tone]:not([data-bk-tone="normal"])');
        const tone = activeCueEl?.dataset?.bkTone || '';
        const snap = {
            campaignId: view.id,
            stagePlate,
            stageBg,
            backdropUrl: shownStageBg,
            primarySlot: primaryActorSlot,
            secondarySlot: secondaryActorSlot,
            primaryActor: lastResolvedActors.primary,
            secondaryActor: lastResolvedActors.secondary,
            cueEl: activeCueEl,
            cueKey: tone ? `${view.id}:${view.state?.seq || 0}:${activeBeat?.text || ''}:${tone}` : '',
            isInitial: tableMotionBaseline,
            isHistory: Boolean(isHistory || activePageKind === 'history' || view.state?.status === 'archived'),
            isReplay: Boolean(view.frozen?.origin?.continuedFromSave && tableMotionBaseline),
        };
        if (stageMotion) {
            stageMotion.update(snap);
            tableMotionBaseline = false;
            return;
        }
        stageMotionLoading ??= import('../components/stage-motion.js').then(({ createTableStageMotion }) => {
            if (destroyed) return;
            stageMotion = createTableStageMotion(bkRoot || document.getElementById('bk-root'));
            stageMotion.update({ ...snap, isInitial: true });
            tableMotionBaseline = false;
        }).catch(() => { stageMotionLoading = null; });
    }

    function currentStageProp() {
        if (isStoryWaiting() && liveProp) return liveProp;
        const newest = latestTurn(view);
        if (newest?.prop) return newest.prop;
        if (!Array.isArray(view.state?.turns) || view.state.turns.length === 0) {
            return view.state?.opening?.prop || null;
        }
        return null;
    }

    function renderStageProp() {
        const prop = currentStageProp();
        if (!prop) {
            stagePropDock.hidden = true;
            clear(stagePropDock);
            delete stagePropDock.dataset.bkPropId;
            stage.dataset.bkHasProp = 'false';
            return;
        }
        stage.dataset.bkHasProp = 'true';
        const mount = (mod) => {
            if (destroyed) return;
            mod.mountStagePropDock({
                root: bkRoot || document.getElementById('bk-root') || element,
                dock: stagePropDock,
                stage,
                prop: currentStageProp(),
                plain: bkRoot?.dataset.bkProps === 'plain' || bkRoot?.dataset.bkPictureless === 'true',
                dismissedIds: dismissedPropIds,
            });
        };
        if (stagePropMod) return mount(stagePropMod);
        stagePropLoading ??= import('../components/stage-prop.js').then((mod) => {
            stagePropMod = mod;
            mount(mod);
        }).catch(() => { stagePropLoading = null; });
    }

    function renderGm() {
        const activeSprites = view.frozen?.gm?.sprites || gm.sprites;
        const expression = activeBeatExpression || expressionFor(view);
        const shown = spriteFor(activeSprites, expression);
        if (shown && !faces.has(shown)) {
            if (faces.size === 0) clear(crestDisc);
            const image = makeFaceImage(shown);
            faces.set(shown, image);
            crestDisc.append(image);
            crestDisc.dataset.bkPortrait = 'true';
        }
        for (const [url, image] of faces) {
            image.hidden = url !== shown;
        }
        if (faces.size === 0) {
            clear(crestDisc);
            crestDisc.append(fallbackCrestIcon());
            crestDisc.dataset.bkPortrait = 'false';
        }
        stage.dataset.bkExpression = expression;
        renderStageActors(shown, expression);
        renderStageProp();
    }

    function releaseCache({ aggressive = false } = {}) {
        let releasedFaces = 0;
        for (const [url, image] of [...faces.entries()]) {
            if (!aggressive && !image.hidden) continue;
            image.removeAttribute('src');
            image.remove();
            faces.delete(url);
            releasedFaces += 1;
        }
        if (faces.size === 0) {
            clear(crestDisc);
            crestDisc.append(fallbackCrestIcon());
            crestDisc.dataset.bkPortrait = 'false';
        }
        let releasedStage = false;
        if (aggressive && shownStageBg) {
            stageBg.removeAttribute('src');
            stageBg.hidden = true;
            delete stagePlate.dataset.bkHasArt;
            shownStageBg = '';
            releasedStage = true;
        }
        if (aggressive) {
            primaryActorImg.removeAttribute('src');
            secondaryActorImg.removeAttribute('src');
            primaryActorSlot.hidden = true;
            secondaryActorSlot.hidden = true;
        }
        return { releasedFaces, releasedStage };
    }

    function setPerf(nextPerf) {
        const next = nextPerf || 'balanced';
        if (next === currentPerf) return;
        currentPerf = next;
        const lite = currentPerf === 'lite';
        stageBg.loading = lite ? 'lazy' : 'eager';
        stageBg.fetchPriority = lite ? 'low' : 'auto';
        for (const image of faces.values()) {
            image.fetchPriority = lite ? 'low' : 'auto';
        }
        if (lite) {
            releaseCache({ aggressive: false });
        } else {
            preloadAllSprites();
        }
        renderGm();
    }

    let renderedStateKey = '';
    function update(next) {
        if (destroyed || !next?.state) return;
        if (next.state.seq < view.state.seq) return;
        const openingPending = Boolean(next.storyteller?.openingPending);
        const stateKey = [
            next.state.seq,
            next.state.phase || '',
            next.state.status || '',
            openingPending ? 'opening' : 'ready',
            next.state.parked ? 'parked' : 'live',
            next.save?.used ? 'saved' : 'unsaved',
            next.save?.canSave ? 'cansave' : 'nosave',
            next.save?.canLoad ? 'canload' : 'noload',
            next.state.castPriority || '',
        ].join(':');
        const sameState = stateKey === renderedStateKey;
        view = next;
        renderedStateKey = stateKey;
        renderNotice();
        if (sameState) return;
        if (!isStoryWaiting(view)) {
            liveStory?.clear();
            liveQueue.length = 0;
            liveProp = null;
        }
        element.dataset.bkPhase = view.state.phase || '';
        renderBattle();
        renderTop();
        renderGm();
        renderPartyPips();
        renderStrip();
        const newest = latestTurn(view);
        if (newest && (Number.isInteger(newest.roll) || newest.callout)) announceRuling(newest.n, newest, chosenChoice(newest));
        renderChoices();
        renderStory();
        renderSide();
        if (view.state.status === 'archived' || view.state.phase === 'sealed') handleSealed();
    }

    function setLayout({ layout, device } = {}) {
        if (layout) element.dataset.bkLayout = layout;
        if (device) element.dataset.bkDevice = device;
        storyPages.setLayout({ layout, device });
        syncSafeLookControl();
        renderStory();
        renderGm();
    }

    function setFlow(nextFlow) {
        const normalized = nextFlow === 'scroll' ? 'scroll' : 'pages';
        if (normalized === currentFlow) return;
        currentFlow = normalized;
        activeBeatExpression = '';
        if (currentFlow === 'scroll') {
            if (choicesBox.parentNode !== manuscript) manuscript.append(choicesBox);
        }
        syncPill();
        renderGm();
        renderChoices();
        renderStory();
    }

    function onKey(event) {
        if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.key === 'Escape' && !menu.hidden) {
            toggleMenu(false);
            menuButton.focus();
            return;
        }
        if (event.key === 'Escape' && tab !== 'story') {
            setTab('story');
            return;
        }
        if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLSelectElement) return;
        if (document.querySelector('dialog.bk-relog[open]')) return;
        const inWidget = event.target instanceof Element && Boolean(event.target.closest('[role="tablist"], [role="menu"], [role="radiogroup"], dialog[open]'));
        if (currentFlow === 'pages' && tab === 'story' && !inWidget) {
            if (event.key === 'ArrowRight') {
                event.preventDefault();
                storyPages.next();
                return;
            }
            if (event.key === 'ArrowLeft') {
                event.preventDefault();
                storyPages.prev();
                return;
            }
            if (event.key === ' ' && !(event.target instanceof HTMLButtonElement) && !(event.target instanceof HTMLAnchorElement)) {
                event.preventDefault();
                storyPages.next();
                return;
            }
        }
        const plaques = [...choicesBox.querySelectorAll('.bk-plaques .bk-plaque:not([disabled])')];
        if (!plaques.length) return;
        const onChoices = currentFlow !== 'pages' || storyPages.isOnChoicesPage();
        if (onChoices && /^[1-5]$/.test(event.key) && window.matchMedia('(min-width: 769px)').matches) {
            const target = plaques[Number(event.key) - 1];
            if (target) {
                event.preventDefault();
                target.focus();
                target.click();
            }
            return;
        }
        const index = plaques.indexOf(document.activeElement);
        if (index < 0) return;
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            const step = event.key === 'ArrowDown' ? 1 : -1;
            plaques[(index + step + plaques.length) % plaques.length].focus();
        }
    }

    function onVisibilityChange() {
        if (destroyed) return;
        if (document.hidden) {
            if (currentPerf === 'lite') releaseCache({ aggressive: true });
            return;
        }
        renderTop();
        renderGm();
    }
    document.addEventListener('visibilitychange', onVisibilityChange);

    element.addEventListener('keydown', onKey);
    element.addEventListener('click', event => {
        if (!menu.hidden && !(event.target instanceof Node && menu.parentElement.contains(event.target))) toggleMenu(false);
    });

    update(firstView);
    follower = sealed ? null : followCampaign(api, view.id, {
        onView: next => update(next),
        onProgress: progress => setProgress(progress),
        onRouteNotice: notice => {
            if (!destroyed && notice?.message) {
                workingCard?.setLabel('', notice.message);
                announcer.textContent = notice.message;
            }
        },
        onStoryEvent: event => {
            if (destroyed || !event) return;
            pushLiveStoryEvent(event);
        },
        onArtProgress: info => {
            if (destroyed || !info) return;
            const pending = Number(info.pendingCount) || 0;
            artBadge.hidden = pending <= 0;
            artBadge.textContent = pending > 1 ? `Drawing art (${pending})` : 'Drawing art...';
            if (info.status === 'done') {
                announcer.textContent = 'New artwork is ready.';
                follower?.poke();
            } else if (info.status === 'failed' && info.error) {
                announcer.textContent = info.error;
            }
        },
        onRemoved: () => {
            if (destroyed) return;
            follower?.close();
            actions.back();
        },
        onSealed: () => handleSealed(),
    });
    if (isWaiting(view)) follower?.poke();

    return Object.freeze({
        element,
        update,
        setProgress,
        setPerf,
        setFlow,
        setLayout,
        releaseCache,
        destroy() {
            destroyed = true;
            document.removeEventListener('visibilitychange', onVisibilityChange);
            const root = document.getElementById('bk-root');
            if (root) {
                delete root.dataset.bkMode;
                root.querySelector('.bk-prop-drawer-overlay')?.remove();
            }
            workingCard?.destroy();
            workingCard = null;
            liveStory?.clear();
            liveStory = null;
            liveQueue.length = 0;
            liveProp = null;
            battleView?.destroy?.();
            stageMotion?.destroy();
            stageMotion = null;
            storyPages.destroy();
            choicesWatch?.disconnect();
            follower?.close();
            composer?.close();
        },
    });
}
