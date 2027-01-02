import { append, button, clear, h, icon, sectionTitle } from '../ui.js';
import { followCampaign, isWaiting } from '../session.js';
import { plaque } from '../components/plaque.js';
import { distinctSprites, expressionFor, gmName, spriteFor } from '../shared/gm-face.js';
import { paintActor } from '../shared/actor-art.js';
import { personaNameOf, personaPortraitOf, personaSpriteArtOf, speakerOf, stageActorsForBeat, stageFocusFor } from '../shared/beats.js';
import { setImageSource } from '../../loaded-images.js';
import { canonicalNpcName } from '../shared/display-names.js';
import { createStoryPages, latestTurn, shortLandscapeMedia } from './story-pages.js';
import {
    choiceCountLabel,
    chosenChoice,
    clockLine,
    clockUrgent,
    rerollLabel,
    rulingSummary,
    tierDisplayLabel,
} from '../shared/labels.js';

const NEXT_PAGE = 'The next page is on its way';
// The server says 'writing' before it knows the page needs it.
const honestProgress = (progress, view) => (progress?.phase === 'starting' && view.state.kamige?.script === 'ahead'
    ? { ...progress, label: NEXT_PAGE } : progress || null);
const TABS = Object.freeze([
    { id: 'story', label: 'Story', icon: 'fa-book-open' },
    { id: 'sheet', label: 'Sheet', icon: 'fa-user' },
    { id: 'journal', label: 'Journal', icon: 'fa-feather' },
    { id: 'items', label: 'Items', icon: 'fa-box-open' },
]);
const DRAWER_TITLES = Object.freeze({ journal: 'Journal', items: 'Items', chatroom: 'Chatroom' });

function namesFor(view) {
    const names = {};
    for (const person of Object.values(view.state?.register?.people || {})) {
        if (person?.id && person?.name) names[person.id] = canonicalNpcName(person.name, person.id);
    }
    for (const item of view.state?.sheet?.inventory || []) names[item.key] = item.name;
    for (const npc of [...(view.state?.npcs || []), ...(view.state?.adventure?.targets?.npcs || [])]) names[npc.id] = canonicalNpcName(npc.name, npc.id);
    for (const m of [...(view.state?.party?.active || []), ...(view.state?.party?.reserve || [])]) {
        if (m?.name) { names[m.id] = m.name; if (m.castId) names[m.castId] = m.name; }
    }
    if (view.state?.avatar?.name) names[view.state.avatar.id] = view.state.avatar.name;
    return names;
}

function speakerFor(view) {
    return view.persona?.name || view.state?.sheet?.name || '';
}

function inBattle(state) {
    if (state?.mode === 'battle' && state.battle) return state.battle;
    if (state?.phase === 'narrating' && state.battleClose) return state.battleClose;
    return null;
}

export function createTable({ api, view: firstView, kittyless = false, perf = 'balanced', flow = 'pages', scene = null, setBusy, actions }) {
    let view = firstView;
    let currentPerf = perf || 'balanced';
    let currentFlow = flow === 'scroll' ? 'scroll' : 'pages';
    const shortLandscape = shortLandscapeMedia();
    let scrollModule = null;
    let scrollLoading = null;
    let activeBeatExpression = '';
    let pendingRuling = null;
    let rolledShown = null;
    let choosing = false;
    let chosenId = '';
    let answeredSeq = -1;
    let lastSetKey = '';
    let confirmId = '';
    let sealed = false;
    let destroyed = false;
    let actBreak = null;
    let actBreakKey = '';
    let actBreakLoading = false;
    let actBreakRun = 0;
    let actBreakRetry = 0;
    let actBreakModules = null;
    let stances = {};
    let stanceKey = '';
    let battleView = null;
    let battleLoading = null;
    let sheetChoice = 'battle';
    let tab = 'story';
    let follower = null;
    let liveProgress = honestProgress(firstView?.storyteller?.progress, firstView);
    let submittingFreeAction = false;
    // An answered set stays locked until the state after it arrives.
    const sending = () => submittingFreeAction || choosing || view.state.seq <= answeredSeq;
    let announcedTurn = Number(latestTurn(firstView)?.n) || 0;
    const bkRoot = document.getElementById('bk-root');
    let rollHeld = 0;
    let rolling = 0;
    let rolls = null;
    const grand = () => bkRoot?.dataset.bkDice === 'grand-roll';
    const loadRolls = () => import('./roll-gate.js').then(m => (rolls = m));
    const roll = (ruling, extra) => {
        rolling++;
        return loadRolls().then(m => m.playRoll(bkRoot, ruling, { ensureStyles: actions?.ensurePlayStyles, names: namesFor(view), kittyless, cue, ...extra }))
            .catch(() => false).finally(() => { rolling--; checkLevel(); });
    };
    let composer = null;
    let composerLoading = null;
    let talk = null;
    let talkLoading = null;
    let talkBeat = null;
    let phoneTalk = null;
    const talkFocus = beat => { if (talkBeat !== beat) { talkBeat = beat; renderGm(); } };
    let reader = null;
    let pointed = null;
    const ensureTalk = () => (talkLoading ??= Promise.all([import('./table-talk.js'), actions?.ensurePlayStyles?.()]).then(([{ createTalk }]) => {
        if (destroyed) return;
        talk = createTalk({
            getView: () => view, kittyless, say, cue, focus: talkFocus, refresh: () => {
                renderChoices();
                if (phoneTalk) renderStory();
            },
            composer: () => composer,
            send: async body => {
                pointed = null;
                const result = await intent(() => api.choose(view.id, body));
                pointed = result?.dialogue?.pointed ?? null;
                return result;
            },
            roll: ruling => grand() && roll(ruling, { stop: () => destroyed }),
            apply: state => update({ ...view, state }),
            controls: disabled => [composer?.barControl({ disabled }), ...pillsFor(disabled)],
            showItem: (npc, start) => ensureSide().then(side => side?.showItem(npc, name => { setTab('story'); return start(name); })),
        });
        renderChoices();
        renderStory();
    }).catch(() => { talkLoading = null; }));

    function ensureComposer(after) {
        if (composer) {
            after?.(composer);
            return Promise.resolve(composer);
        }
        composerLoading ??= import('../components/action-composer.js').then(({ createTableComposer }) => {
            if (destroyed) return null;
            composer = createTableComposer({
                root: bkRoot,
                api,
                getView: () => view,
                isTalk: () => view.state.mode === 'dialogue',
                onSendSpeech: line => ensureTalk().then(() => talk?.speak(line) ?? false),
                onSubmitFreeAction: text => chooseFreeAction(text),
                onChange: request => renderChoices(request),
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

    const pillsFor = disabled => (composer ? composer.pillControls({ disabled }) : fallbackPillControls({ disabled }));

    function fallbackPillControls({ disabled = false } = {}) {
        const phone = bkRoot?.dataset.bkDevice === 'phone';
        if (!phone) ensureComposer();
        const own = !phone || bkRoot?.dataset.bkSpeech === 'hidden';
        return [button(own ? 'Own action' : 'Act or speak', {
            iconName: 'fa-feather-pointed', className: own ? 'bk-act-speak-pill' : 'bk-act-speak-pill bk-say-pill', disabled,
            onclick: () => ensureComposer(c => c.openAction({ disabled })),
        })];
    }

    const announcer = h('p', { class: 'bk-announce', role: 'status', 'aria-live': 'polite' });
    let moments = null;
    let momentsLoading = null;
    const topTitle = h('strong', { class: 'bk-topbar-title' });
    const topMeta = h('span', { class: 'bk-topbar-meta' });
    const topClocks = h('span', { class: 'bk-topbar-clocks', dataset: { bkWidget: 'clocks' } });
    const artBadge = h('span', { class: 'bk-badge', hidden: true, dataset: { bkArtProgress: 'true' } });
    const tierBadge = h('span', { class: 'bk-tier-badge' });
    const callSide = method => (sideController ? sideController[method]() : ensureSide());
    const syncSaveMenuItems = () => callSide('syncSaveMenuItems');
    const snd = f => actions.audio?.()?.then?.(a => a && f(a));
    const cue = (t, d) => void snd(a => a.cue(t, d));
    const say = t => { announcer.textContent = t; };
    const doSafeLook = () => { actions.safeLook(); syncSafeLookControl(); say('Switched to Safe look. Custom CSS is paused.'); };
    const menuItems = {};
    const menu = h('div', { class: 'bk-menu', role: 'menu', hidden: true });
    let menuLoading = null;
    let menuOpening = false;
    const onViewUpdate = next => {
        const fresh = next?.campaign?.state ? next.campaign : next;
        if (!destroyed && fresh?.state && fresh.id === view.id) update(fresh);
    };
    const onModelsSaved = async () => { composer?.resetChecks(); if (!destroyed) await refetch(); };
    const buildMenu = () => (menuLoading ??= import('./table-menu.js').then(({ fillTableMenu }) => {
        if (destroyed) return;
        Object.assign(menuItems, fillTableMenu(menu, {
            actions, api, say, snd, menuButton, toggleMenu, openStoryLog, forfeit, doSafeLook, refetch,
            getView: () => view, onViewUpdate, onSaved: onModelsSaved, roomStyle: () => callSide('roomStyle'),
        }));
        syncSaveMenuItems();
    }).catch(() => {
        menuLoading = null;
        say('The table menu could not load. Try again.');
    }));
    const safeLookButton = actions.safeLook ? button('Safe look', {
        variant: 'menu',
        iconName: 'fa-shield-halved',
        className: 'bk-safe-look-btn',
        hidden: bkRoot?.dataset.bkCustomCss !== 'active',
        onclick: doSafeLook,
    }) : null;
    const syncSafeLookControl = () => { if (safeLookButton) safeLookButton.hidden = bkRoot?.dataset.bkCustomCss !== 'active'; };
    const menuButton = button('Table menu', {
        variant: 'menu',
        iconName: 'fa-ellipsis-vertical',
        className: 'bk-icon-btn bk-menu-button',
        'aria-label': 'Table menu',
        'aria-haspopup': 'menu',
        'aria-expanded': 'false',
        onclick: () => toggleMenu(),
    });
    menuButton.addEventListener('pointerdown', () => void buildMenu(), { once: true });

    const muteButton = actions.audio ? button('Mute sound', { variant: 'menu', iconName: 'fa-volume-high', className: 'bk-icon-btn bk-mute' }) : null;
    if (muteButton) snd(a => a.bindMute(muteButton));
    const topbar = h('header', { class: 'bk-topbar' }, [
        button('Back', { variant: 'menu', iconName: 'fa-arrow-left', className: 'bk-icon-btn bk-back', 'aria-label': 'Back to the Hall', onclick: () => actions.back() }),
        h('div', { class: 'bk-topbar-titles' }, [topTitle, topMeta]),
        topClocks,
        artBadge,
        safeLookButton,
        tierBadge,
        muteButton,
        h('div', { class: 'bk-menu-wrap' }, [menuButton, menu]),
    ]);

    function fitTopbar() {
        const over = () => {
            delete topbar.dataset.bkShort;
            if ([topTitle.parentElement, topTitle, topMeta].some(node => node.scrollWidth > node.clientWidth + 1)) topbar.dataset.bkShort = '';
        };
        delete topbar.dataset.bkBadgeWrap;
        if (!artBadge.hidden && globalThis.matchMedia?.('(max-width: 768px)').matches) topbar.dataset.bkBadgeWrap = '';
        over();
        if (artBadge.hidden || topbar.dataset.bkBadgeWrap !== undefined) return;
        const bar = topbar.getBoundingClientRect();
        const badge = artBadge.getBoundingClientRect();
        if (artBadge.scrollWidth <= artBadge.clientWidth + 1 && badge.right <= bar.right + 1 && topbar.scrollWidth <= topbar.clientWidth + 1) return;
        topbar.dataset.bkBadgeWrap = '';
        over();
    }
    const topbarFit = window.ResizeObserver && new ResizeObserver(fitTopbar);
    topbarFit?.observe(topbar);
    topbarFit?.observe(topTitle);
    topbarFit?.observe(topMeta);
    topbarFit?.observe(artBadge);

    const strip = h('div', { class: 'bk-strip', 'aria-label': 'At a glance' });
    const stripFit = window.ResizeObserver && new ResizeObserver(fitStrip);
    stripFit?.observe(strip);
    function fitStrip() {
        const rows = new Set([...strip.children].filter(node => node.getClientRects().length).map(node => Math.round(node.getBoundingClientRect().top / 4)));
        strip.dataset.bkRows = rows.size > 1 ? String(rows.size) : '';
        if (parseFloat(getComputedStyle(document.documentElement).fontSize) > 16.5) strip.dataset.bkLarge = ''; else delete strip.dataset.bkLarge;
    }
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
    let sprites = null;
    let spritesLoading = null;
    let pageFaces = [];
    const fetchAhead = () => {
        for (const url of pageFaces) sprites?.load(url);
        if (currentPerf !== 'lite') sprites?.ahead(view, gm);
    };
    function addFace(url) {
        if (faces.has(url)) return;
        if (faces.size === 0) clear(crestDisc);
        const image = makeFaceImage(url);
        faces.set(url, image);
        crestDisc.append(image);
        crestDisc.dataset.bkPortrait = 'true';
    }
    function preloadAllSprites() {
        for (const url of distinctSprites(view.frozen?.gm?.sprites || gm.sprites)) addFace(url);
        fetchAhead();
    }
    preloadAllSprites();
    const stageBg = h('img', { class: 'bk-stage-bg', alt: '', decoding: 'async', draggable: 'false', hidden: true });
    if (currentPerf === 'lite') {
        stageBg.loading = 'lazy';
        stageBg.fetchPriority = 'low';
    }
    let shownStageBg = '';
    let stageUpright = null;
    const stageShape = window.ResizeObserver && new ResizeObserver(() => {
        const upright = stage.clientHeight > stage.clientWidth;
        if (!stage.clientWidth || upright === stageUpright) return;
        stageUpright = upright;
        renderTop();
        moments?.update(view, choosing || submittingFreeAction);
    });
    let secondaryActorImg = h('img', { class: 'bk-actor-sprite', alt: '', decoding: 'async', draggable: 'false' });
    let secondaryActorSlot = h('div', { class: 'bk-actor-slot bk-actor-secondary', dataset: { bkActorState: 'empty', bkFit: 'pending' }, hidden: true }, [secondaryActorImg]);
    let primaryActorImg = h('img', { class: 'bk-actor-sprite', alt: '', decoding: 'async', draggable: 'false' });
    let primaryActorSlot = h('div', { class: 'bk-actor-slot bk-actor-primary', dataset: { bkActorState: 'empty', bkFit: 'pending' }, hidden: true }, [primaryActorImg]);
    const stageCrest = h('div', { class: 'bk-stage-crest', hidden: true });
    const castSpace = h('div', { class: 'bk-stage-cast-space', 'aria-hidden': 'true' });
    const castNames = h('div', { class: 'bk-stage-cast' });
    const stageCast = h('div', { class: 'bk-stage-cast-wrap', hidden: true }, [castSpace, castNames]);
    const stageActors = h('div', { class: 'bk-stage-actors', 'aria-hidden': 'true' }, [secondaryActorSlot, primaryActorSlot, stageCrest]);
    for (const img of [primaryActorImg, secondaryActorImg]) img.addEventListener('error', () => pictureFailed(img.getAttribute('src')));
    const stagePropDock = h('div', { class: 'bk-prop-dock', hidden: true });
    let lastResolvedActors = { primary: null, secondary: null };
    const partyPips = h('div', { class: 'bk-party-pips' });
    let activeBeat = null;
    let activePageKind = 'beat';

    const stagePlate = h('div', { class: 'bk-plate' }, [
        stageBg,
        h('div', { class: 'bk-stage-tint', 'aria-hidden': 'true' }),
        h('div', { class: 'bk-stage-plate' }, [stageTitle, stageLocation, stageCast]),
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
    stageShape?.observe(stage);
    const story = h('section', { class: 'bk-story', 'aria-label': 'Story', 'aria-live': 'polite' });
    const choicesBox = h('section', { class: 'bk-choices', id: 'bk-choices', 'aria-label': 'Choices' });
    const noticeHost = h('div', { class: 'bk-table-notice' });
    const noticeOverlay = h('div', { class: 'bk-table-notice' });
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
    function showBeat(beat, kind, turn) {
        if (turn) cue(beat?.tag === 'aside' ? 'aside' : 'page', { direction: turn });
        activeBeat = beat || null;
        activePageKind = kind || 'beat';
        activeBeatExpression = beat?.role === 'gm' && beat.expression ? beat.expression : '';
        element.dataset.bkPageKind = activePageKind;
        renderGm();
        if (inBattle(view.state)) battleView?.setSpeaker(beat);
        reader?.sync();
    }
    const storyPages = createStoryPages({
        choicesBox,
        kittyless,
        onBeatChange: showBeat,
        onFaces: (urls) => { pageFaces = urls; fetchAhead(); },
        onOpenLog: trigger => openStoryLog(trigger),
    });
    const tools = { api, view: () => view, intent, update, cue, say, kittyless };
    reader = scene?.mountReader(storyPages.element, document.getElementById('bk-root'), tools);
    const hearing = scene?.createHearing(tools);
    const battleHolder = h('div', { class: 'bk-battle-holder' });
    const manuscript = h('div', { class: 'bk-manuscript' }, [parkedBanner, story, noticeHost, currentFlow === 'scroll' ? choicesBox : null].filter(Boolean));
    const left = h('div', { class: 'bk-left bk-custom-look-scope', dataset: { bkLookScope: 'play' } }, [stage, battleHolder, manuscript, noticeOverlay]);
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
        hidden: item.id === 'items' && !view.state?.adventure,
        onclick: () => setTab(item.id),
    }, [icon(item.icon), h('span', { text: item.label })]));
    const tabs = h('nav', { class: 'bk-tabs', role: 'tablist', 'aria-label': 'Table sections' }, tabButtons);

    const element = h('div', {
        class: 'bk-table-view',
        dataset: { bkTab: tab, bkDrawer: 'closed', bkPageKind: activePageKind },
    }, [topbar, strip, scroller, pill, tabs, announcer]);

    const bonds = scene?.mountBonds({ element, topbar, folio, host: storyPages.element, tabs: tabButtons, setTab, view: () => view, api, update, cue, say });

    function setTab(id) {
        if (id === 'journal') {
            if (!sideController) ensureSide();
            else if (!sideController.hasJournalPages()) id = 'story';
        }
        if (id === 'items' && !view.state?.adventure) id = 'story';
        tab = id;
        element.dataset.bkTab = id;
        const closed = id === 'story' || id === 'bonds';
        element.dataset.bkDrawer = closed ? 'closed' : id;
        drawerScrim.hidden = closed;
        drawerTitle.textContent = DRAWER_TITLES[id] || 'Sheet';
        for (const node of tabButtons) node.setAttribute('aria-selected', String(node.dataset.bkTab === id));
        scroller.scrollTop = 0;
        const inner = right.querySelector('.bk-right-inner');
        if (inner) inner.scrollTop = 0;
        sideController?.syncRoom();
        bonds?.sync();
    }

    function toggleMenu(force) {
        const open = typeof force === 'boolean' ? force : menu.hidden && !menuOpening;
        if (open && !menu.firstChild) {
            menuOpening = true;
            void buildMenu().then(() => {
                const wanted = menuOpening;
                menuOpening = false;
                if (wanted && menu.firstChild && !destroyed) toggleMenu(true);
            });
            return;
        }
        menuOpening = false;
        menu.hidden = !open;
        menuButton.setAttribute('aria-expanded', String(open));
        if (open) menu.querySelector('[role="menuitem"]:not([disabled]):not([hidden])')?.focus();
    }

    let refusal = null;
    let refusals = 0;

    /** A refused move is told among the choices where a card beside the story has no room of its own. */
    function toldInChoices() {
        if (!('bkSmallPages' in element.dataset) || view.state.phase !== 'awaiting-choice' || inBattle(view.state)) return false;
        const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
        return shortLandscape.matches || left.clientWidth <= 20 * rem || Boolean(noticeHost.firstChild);
    }

    function forgetRefusal() {
        sideController?.refused();
        refusal = null;
        delete element.dataset.bkRefused;
        for (const line of element.querySelectorAll('.bk-press-refused')) line.remove();
    }

    function showRefusal(side, error, said, state) {
        if (destroyed) return;
        const inline = Boolean(side) && toldInChoices();
        const text = side?.refused(error, said, state, inline) || said;
        if (inline) {
            refusal = h('p', { class: 'bk-free-action-status bk-press-refused', text });
            element.dataset.bkRefused = String(refusals += 1);
            renderChoices();
        }
        say(text);
    }

    async function intent(run) {
        setBusy(true);
        forgetRefusal();
        try {
            return await run();
        } catch (error) {
            if (error?.status === 409 && error.code === 'campaign_sealed') {
                handleSealed();
                return null;
            }
            if (error?.name !== 'AbortError') {
                const { state } = view;
                const said = (error?.status && error.message) || 'That did not go through. Try again.';
                ensureSide().catch(() => null).then(side => showRefusal(side, error, said, state));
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

    const choose = (...args) => sendChoice(...args).finally(checkLevel);

    async function sendChoice(choice, { confirmed = false } = {}) {
        if (sending() || view.state.phase !== 'awaiting-choice' || (inBattle(view.state) && !confirmed)) return;
        if (choice.risk === 'deadly' && !confirmed && confirmId !== choice.id) {
            confirmId = choice.id;
            renderChoices();
            choicesBox.querySelector(`[data-choice-id="${CSS.escape(choice.id)}"]`)?.focus();
            return;
        }
        const said = composer ? composer.takeSpeech() : { ok: true, spoken: null };
        if (!said.ok) {
            say(said.reason);
            choicesBox.querySelector('#bk-say-input')?.focus();
            return;
        }
        confirmId = '';
        choosing = true;
        chosenId = choice.id;
        // The pager can move these buttons.
        for (const node of manuscript.querySelectorAll('button.bk-plaque, .bk-talk-chip, .bk-shop-chip, .bk-reroll, .bk-act-speak-pill, .bk-free-action-pill, .bk-say-pill, .bk-free-action-submit')) {
            if (node.dataset.choiceId) {
                node.dataset.bkState = node.dataset.choiceId === chosenId ? 'chosen' : 'locked';
                // Preserve locked card sizes.
                if (node.dataset.bkState === 'locked') {
                    node.querySelector('.bk-odds')?.append(h('span', { class: 'bk-locked', text: 'Locked' }));
                }
            }
            node.disabled = true;
        }
        cue('choose');
        const sentSeq = view.state.seq;
        const body = { seq: sentSeq, choiceId: choice.id };
        if (said.spoken) body.say = said.spoken;
        const changed = stanceChanges();
        if (changed) body.stances = changed;
        let tried = sentSeq;
        const result = await again((id, sent) => {
            tried = sent.seq;
            return api.choose(id, sent);
        }, body, 'choices', choice).finally(() => { choosing = false; });
        if (!result) {
            renderChoices();
            return;
        }
        answeredSeq = tried;
        composer?.sent();
        if (view.state.seq > sentSeq) renderChoices();
        if (['talk', 'hearing', 'press'].includes(choice.kind)) return void update({ ...view, state: result.state });
        if (choice.kind === 'battle' || choice.kind === 'encounter') {
            if (result.battle?.result) cue('battle-end', result.battle);
            if (result.battle?.report) say(result.battle.result ? `The battle is over: ${result.battle.result.replace(/-/g, ' ')}.` : 'Round resolved.');
            if (result.ruling?.check && grand()) roll(result.ruling, { compact: true, stop: () => destroyed });
            return;
        }
        if (result.ruling) {
            showRuling(result.ruling.turn, result.ruling, choice, { ...result.ruling, n: result.ruling.turn, chosen: choice.id, spoken: said.spoken, choiceSets: [{ choices: [choice] }] });
        }
    }

    async function showRuling(n, ruling, choice, pending) {
        pendingRuling = pending;
        if (pending.check && grand()) {
            rollHeld = n;
            await roll(pending, {
                stop: () => destroyed,
                onStart: () => { rolledShown = n; announcer.textContent = 'Rolling'; },
            });
            rollHeld = 0;
        }
        if (destroyed) return;
        announceRuling(n, ruling, choice);
        renderStory();
    }

    async function chooseFreeAction(freeActionText) {
        if (view.state.mode === 'dialogue') {
            await ensureTalk();
            if (talk) return talk.typed(freeActionText);
            return false;
        }
        const { runFreeAction } = await import('./table-free-action.js');
        return runFreeAction({
            gm,
            getView: () => view,
            getComposer: () => composer,
            isSubmitting: sending,
            announce: say,
            focusSayInput: () => choicesBox.querySelector('#bk-say-input')?.focus(),
            beginSubmit: () => {
                confirmId = '';
                submittingFreeAction = true;
                composer?.setBusy(true);
                for (const n of choicesBox.querySelectorAll('.bk-plaque')) { n.dataset.bkState = 'locked'; n.disabled = true; }
                liveProgress = { phase: 'calling', label: 'Weighing your move...' };
                say(liveProgress.label);
                renderChoices();
            },
            stanceChanges,
            submitIntent: (id, body) => intent(() => api.choose(id, body)),
            endSubmit: () => { submittingFreeAction = false; composer?.setBusy(false); },
            clearProgressAndRender: () => { setProgress(null); renderChoices(); },
            setLiveProgress: setProgress,
            point: to => scene?.pointTo(choicesBox, to),
            renderChoices,
            handleFreeActionRuling: (n, ruling, choice) => {
                const shown = Number(latestTurn(view)?.n || 0) >= n;
                if (shown) announceRuling(n, ruling, choice);
                else showRuling(n, ruling, choice, ruling);
            },
        }, freeActionText);
    }

    function stanceChanges() {
        const battle = inBattle(view.state);
        if (!battle) return null;
        const changed = {};
        for (const a of battle.actors || []) {
            if (a.kind === 'member' && stances[a.id] && stances[a.id] !== (a.stance || 'balanced')) changed[a.id] = stances[a.id];
        }
        return Object.keys(changed).length ? changed : null;
    }

    function pickStance(memberId, stance) {
        stances = { ...stances, [memberId]: stance };
        for (const n of element.querySelectorAll('.bk-stance')) {
            if (n.dataset.memberId === memberId) n.setAttribute('aria-pressed', String(n.dataset.stance === stance));
        }
    }

    const seqBody = extra => ({ seq: view.state.seq, ...extra });
    const reroll = () => !sending() && view.state.phase === 'awaiting-choice' ? intent(() => api.reroll(view.id, seqBody())) : undefined;
    // Retry a still-valid choice after a background revision.
    const who = state => String(state.party?.active?.map(member => member.id));
    const again = (send, body, key, part, party = who(view.state)) => intent(() => send(view.id, body).catch(error => {
        const now = error?.code === 'stale_seq' && error.body?.state;
        if (!now?.[key] || who(now) !== party || !JSON.stringify(now[key]).includes(JSON.stringify(part))) throw error;
        return send(view.id, { ...body, seq: now.seq });
    }));
    const advance = body => again(api.advance, seqBody(body), 'advance', view.state.advance);
    const setParty = active => again(api.party, seqBody({ active }), 'party', view.state.party);
    const resume = () => intent(() => api.resume(view.id, seqBody()));

    function isOpeningWaiting(target = view) {
        const s = target?.state;
        return Boolean(target?.storyteller?.openingPending && s?.opening?.source === 'template' && !(s?.turns?.length));
    }

    function canRetryOpening(target = view) {
        const s = target?.state;
        const n = target?.storyteller?.notice;
        return Boolean(s?.status === 'active' && s.phase === 'awaiting-choice' && !(s.turns?.length) && s.opening?.source === 'template' && !target?.storyteller?.openingPending && n?.step === 'opening' && n.reason !== 'offline_mode' && n.reason !== 'no_connection');
    }

    const isHeld = () => view.state?.phase === 'paused-error' && view.storyteller?.notice?.retry === true;

    let battleRetryBusy = false;
    function canRetryBattle(target = view) {
        const s = target?.state;
        const n = target?.storyteller?.notice;
        return Boolean(
            s?.status === 'active'
            && s.mode === 'battle'
            && s.battle
            && !s.battle.result
            && s.battle.narrationSource === 'template'
            && n?.step === 'battle'
            && n.reason !== 'offline_mode'
            && n.reason !== 'no_connection'
            && !battleRetryBusy,
        );
    }

    async function retryBattle() {
        if (!canRetryBattle()) return;
        battleRetryBusy = true;
        sideController?.renderNotice();
        try {
            const round = Math.max(1, (Number(view.state?.battle?.round) || 2) - 1);
            const seq = Number.isInteger(view.state?.seq) ? view.state.seq : undefined;
            const result = await intent(() => api.retryBattleNarration(view.id, { round, ...(seq !== undefined ? { seq } : {}) }));
            if (result?.campaign) update(result.campaign);
        } finally {
            battleRetryBusy = false;
            sideController?.renderNotice();
        }
    }

    async function retryOpening() {
        if (!canRetryOpening()) return;
        const result = await intent(() => api.retryOpening(view.id));
        if (result?.campaign) update(result.campaign);
    }

    let choicesRetryBusy = false;
    function canRetryChoices(target = view) {
        const s = target?.state;
        const st = target?.storyteller;
        return Boolean(s && s.status === 'active' && !isHeld() && (st?.choicesRetry === true || (st?.notice?.step === 'choices' && st?.notice?.retry === true)));
    }

    async function retryChoices() {
        if (!canRetryChoices() || choicesRetryBusy) return;
        choicesRetryBusy = true;
        sideController?.renderNotice();
        try {
            const result = await intent(() => api.retryChoices(view.id));
            if (result?.campaign) update(result.campaign);
        } finally {
            choicesRetryBusy = false;
            sideController?.renderNotice();
        }
    }

    async function forfeit(words) {
        toggleMenu(false);
        const side = sideController || await ensureSide();
        if (side && !destroyed) await side.confirmForfeit(intent, words);
    }

    function announceRuling(turnNumber, ruling, choice) {
        if (!(Number(turnNumber) > announcedTurn) || rollHeld === Number(turnNumber)) return;
        announcedTurn = Number(turnNumber);
        say(rulingSummary(ruling, choice, namesFor(view)));
    }

    function handleSealed() {
        if (sealed || destroyed) return;
        sealed = true;
        follower?.close();
        actions.sealed(view.id, view);
    }

    function paintArtBadge(pending) {
        artBadge.hidden = pending <= 0;
        artBadge.textContent = pending > 1 ? `Drawing art (${pending})` : 'Drawing art...';
        if (topbar.isConnected) fitTopbar();
    }

    function renderTop() {
        const state = view.state;
        topTitle.textContent = view.world?.title || view.title || 'Boxes & Kitties';
        const round = inBattle(state) ? state.battle : null;
        const act = Number(state.act) || 1;
        topMeta.textContent = round
            ? `Act ${act} · Round ${Number(round.round) || 1} of ${Number(round.maxRounds) || 10}`
            : `Act ${act} · Turn ${Number(state.turn) || 1}`;
        scene?.nameChapter(topMeta, act, state.turn, round);
        topClocks.textContent = clockLine('Doom', state.clocks?.doom);
        topClocks.dataset.bkSurface = clockUrgent(state.clocks?.doom) ? 'true' : 'false';
        paintArtBadge(Number(view.artJobs?.pendingCount) || 0);
        const continuedFromSave = Boolean(view.frozen?.origin?.continuedFromSave || view.save?.continuedFromSave);
        tierBadge.textContent = tierDisplayLabel(view.frozen?.tier, { kittyless, continuedFromSave });
        tierBadge.dataset.bkTier = view.frozen?.tier || '';
        tierBadge.dataset.bkContinued = continuedFromSave ? 'true' : 'false';
        if (topbar.isConnected) fitTopbar();
        syncSaveMenuItems();
        syncParkedBanner();
        stageTitle.textContent = state.scene?.title || view.world?.title || '';
        const location = state.scene?.locationName || view.world?.setting || '';
        stageLocation.textContent = location === stageTitle.textContent ? '' : location;
        stageLocation.hidden = !stageLocation.textContent;
        const nextBg = drawingFor(view.art?.sceneBg, view.art?.sceneBgUpright) ?? shownStageBg;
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
        const st = view.state;
        const label = rerollLabel(st.choices, { tier: view.frozen?.tier, rerollsPerTurn: st.limits?.rerollsPerTurn ?? view.frozen?.limits?.rerollsPerTurn ?? 1 });
        const disabled = st.phase !== 'awaiting-choice' || sending();
        const pills = pillsFor(disabled);
        if (st.kamige || label === 'Ironcat: no rerolls') {
            return h('div', { class: 'bk-reroll-row' }, [freeBar, ...pills, !st.kamige && h('span', { class: 'bk-badge bk-reroll-badge', text: label })].filter(Boolean));
        }
        const spent = label === 'Reroll spent' || label === 'No rerolls left';
        return h('div', { class: 'bk-reroll-row' }, [
            freeBar,
            ...pills,
            button(label, { iconName: spent ? 'fa-lock' : 'fa-rotate', className: 'bk-reroll', title: label, disabled: spent || disabled, onclick: reroll }),
            spent && label === 'Reroll spent' ? h('p', { class: 'bk-quiet bk-reroll-note', text: 'Reroll spent. These are your choices this turn.' }) : null,
        ].filter(Boolean));
    }

    const renderStrip = () => callSide('renderStrip');

    function openStoryLog(trigger) {
        import('./relog.js').then(({ openRelog }) => {
            if (destroyed) return;
            openRelog({
                api, say, view, getView: () => view, names: namesFor(view), kittyless, trigger,
                root: document.getElementById('bk-root'), older: n => api.turns(view.id, 30, n),
                onDraftSummary: stop => api.draftStorySummary(view.id, stop),
                onAcceptSummary: body => api.acceptStorySummary(view.id, body),
                onViewUpdate, onModelsSaved,
            });
        }).catch(() => {});
    }

    function loadScrollModule() {
        scrollLoading ??= import('./story-scroll.js').then(mod => {
            scrollModule = mod;
            if (!destroyed && currentFlow === 'scroll') renderStory();
            return mod;
        }).catch(() => { scrollLoading = null; return null; });
        return scrollLoading;
    }

    async function useHouseTemplate() {
        const result = await intent(() => api.skipNarration(view.id));
        if (result?.state) update(result);
        else if (result?.view?.state) update(result.view);
    }

    let liveStory = null;
    let liveStoryLoading = null;
    const liveQueue = [];
    let liveProp = null;

    const isStoryWaiting = (t = view) => Boolean(t?.state && (isOpeningWaiting(t) || t.state.phase === 'narrating' || t.state.status === 'ending' || t.state.phase === 'ending'));

    let livePart = false;
    let liveTimer = 0;
    let liveRest = 0;

    /** Words can arrive faster than a long turn is laid out: the table rests as long as the last layout took. */
    function drawLive() {
        const structural = livePart;
        livePart = false;
        liveTimer = 0;
        if (destroyed || !isStoryWaiting()) return;
        const began = performance.now();
        if (structural) renderStory();
        else {
            if (activeBeat?.live && inBattle(view.state)) battleView?.setSpeaker(activeBeat);
            storyPages.refit(true, true);
        }
        const ended = performance.now();
        liveRest = ended - began > 30 ? ended * 2 - began : 0;
    }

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
                            livePart ||= structural;
                            if (liveTimer) return;
                            const wait = liveRest - performance.now();
                            if (wait > 0) liveTimer = setTimeout(drawLive, wait);
                            else drawLive();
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

    function syncWorkingCard() {
        if (sideController) return sideController.syncWorkingCard();
        const st = view.state;
        const opening = isOpeningWaiting();
        const wait = opening || st.phase === 'narrating' || st.phase === 'rerolling' || st.status === 'ending' || st.phase === 'ending';
        if (!wait) return null;
        ensureSide();
        const node = h('div', { class: 'bk-working', text: liveProgress?.label || (st.kamige?.script === 'ahead' ? NEXT_PAGE : `${gmName(gm)} is writing what happens next`) });
        if (opening) node.dataset.bkOpeningPending = 'true';
        return node;
    }

    function setProgress(progress) {
        if (destroyed) return;
        liveProgress = honestProgress(progress, view);
        sideController?.setProgress(liveProgress);
    }

    function renderStory() {
        if (pressed) {
            heldStory = true;
            return;
        }
        heldStory = false;
        pendingFocus = null;
        unfitted = false;
        const turns = Array.isArray(view.state.turns) ? view.state.turns : [];
        if (pendingRuling && turns.some(turn => turn.n === pendingRuling.n)) pendingRuling = null;
        // Checks we did not start.
        const pc = pendingRuling || choosing || submittingFreeAction || view.state.phase !== 'narrating' ? null : view.state.pendingCheck;
        if (Number.isInteger(pc?.roll) && !turns.some(turn => turn.n === pc.turn)) {
            const { choiceId, ...check } = pc;
            pendingRuling = { ...pc, n: pc.turn, chosen: choiceId, check, cardOpen: true };
            rolledShown = pc.turn;
        }
        const held = rollHeld > 0;
        const shared = {
            view: held ? { ...view, state: { ...view.state, turns: turns.filter(turn => turn.n !== rollHeld) } } : view,
            names: namesFor(view),
            pendingRuling: held ? null : pendingRuling,
            rolledShown,
            setRolledShown: n => {
                if (pendingRuling && n !== rolledShown) cue(Number.isInteger(pendingRuling.roll) ? 'roll' : 'callout', pendingRuling);
                rolledShown = n;
            },
            clearPending: () => { if (!held) pendingRuling = null; },
            battleView,
            isOpeningWaiting: isOpeningWaiting(),
            workingNode: syncWorkingCard(),
            notice: noticeHost,
            placeNotice: () => sideController?.placeNotice(),
            liveStory: !held && isStoryWaiting() && liveStory?.hasBeats() ? liveStory : null,
        };
        if ((shortLandscape.matches || bkRoot?.dataset.bkDevice === 'phone') && (currentFlow === 'pages' || phoneTalk)) element.dataset.bkSmallPages = '';
        else delete element.dataset.bkSmallPages;
        if (currentFlow === 'scroll' && !phoneTalk) {
            storyPages.restoreChoices();
            if (choicesBox.parentNode !== manuscript) manuscript.append(choicesBox);
            if (!scrollModule) { loadScrollModule(); return; }
            showBeat(scrollModule.renderScrollStory({ ...shared, story, speaker: speakerFor(view), scroller, kittyless }));
            return;
        }
        if (storyPages.element.parentNode !== story) {
            clear(story);
            story.append(storyPages.element);
        }
        storyPages.render({ ...shared, hasChoices: choicesBox.childNodes.length > 0, phoneTalk });
    }

    let pressed = false;
    let pressCleanup = null;
    let pressTimer = 0;
    let owed = false;
    let unfitted = false;
    let heldStory = false;
    let pendingFocus = null;

    function clearPress(keepPressed = false) {
        pressCleanup?.abort();
        pressCleanup = null;
        clearTimeout(pressTimer);
        pressTimer = 0;
        if (!keepPressed) pressed = false;
    }

    function releasePress() {
        clearPress(true);
        pressTimer = setTimeout(() => {
            pressTimer = 0;
            pressed = false;
            if (destroyed) return;
            if (owed) renderChoices();
            if (heldStory) renderStory();
        });
    }

    manuscript.addEventListener('pointerdown', event => {
        if (!event.target.closest?.('.bk-choices')) return;
        clearPress();
        pressed = true;
        const done = new AbortController();
        pressCleanup = done;
        const opts = { capture: true, signal: done.signal };
        for (const type of ['pointerup', 'pointercancel']) window.addEventListener(type, releasePress, opts);
        // A press released outside the window may send no pointer event; never leave redraws frozen.
        window.addEventListener('blur', releasePress, { signal: done.signal });
        document.addEventListener('visibilitychange', () => { if (document.hidden) releasePress(); }, { signal: done.signal });
        pressTimer = setTimeout(releasePress, 4000);
    });

    /** Redrawn choices are laid out over their pages again, unless the caller draws the story itself. */
    function renderChoices(request) {
        if (request?.cancelFocus) pendingFocus = null;
        else if (request?.focus) pendingFocus = request.focus;
        drawChoices();
        if (owed || unfitted || !('bkSmallPages' in element.dataset)) return;
        unfitted = true;
        queueMicrotask(() => { if (unfitted && !destroyed) renderStory(); });
    }

    function drawChoices() {
        const state = view.state;
        const offered = state.phase === 'awaiting-choice' ? (state.choices?.offered || []) : [];
        const people = state.kamige && state.phase === 'awaiting-choice' ? (state.choices?.talks?.length || 0) + (state.kamige.deduction ? 1 : 0) : 0;
        const any = offered.length + people > 0;
        const dealt = any && state.mode !== 'dialogue';
        const setKey = JSON.stringify([state.turn, state.choices?.set, offered]);
        const sameSet = dealt && setKey === lastSetKey;
        if (!dealt && lastSetKey) lastSetKey = '-';
        owed = pressed && sameSet;
        if (owed) return;
        const requestedFocus = pendingFocus;
        pendingFocus = null;
        const focused = document.activeElement;
        const was = sameSet && focused?.closest('.bk-choices') && manuscript.contains(focused) ? focused : null;
        storyPages.restoreChoices();
        phoneTalk = null;
        delete element.dataset.bkPagedTalk;
        const sayFocused = focused?.id === 'bk-say-input';
        const freeFocused = focused?.id === 'bk-free-action-input';
        pillWanted = false;
        syncPill();
        if (state.mode !== 'dialogue') talkFocus(null);
        if (state.phase === 'awaiting-advance') {
            renderActBreak();
            return;
        }
        actBreak = null;
        actBreakKey = '';
        actBreakLoading = false;
        actBreakRun += 1;
        clear(choicesBox);
        if (isOpeningWaiting()) return;
        if (state.phase === 'paused-error') {
            const notice = view.storyteller?.notice;
            const why = notice?.reason;
            const fallbackCopy = why === 'timeout' ? 'The connection dropped part-way. Nothing was lost. Retry?' : why === 'checks_failed' ? 'The Storyteller reply did not follow the table rules. Your roll stands. Retry, or use the plain report.' : why === 'stopped' ? 'You stopped the storyteller. Your roll stands. Retry the telling?' : 'The storyteller did not answer. Your roll stands. Retry the telling?';
            const copy = h('p', { class: 'bk-paused-reason', text: fallbackCopy });
            if (why === 'checks_failed' && notice) {
                import('../components/storyteller.js').then(m => {
                    if (m?.describeChecksFailure && copy.isConnected) {
                        copy.textContent = `${m.describeChecksFailure(notice)} Your roll stands. Retry, or use the plain report.`;
                    }
                }).catch(() => {});
            }
            choicesBox.append(
                copy,
                button('Retry', { variant: 'primary', iconName: 'fa-rotate-right', className: 'bk-resume', onclick: () => resume() }),
                button('Use the plain report', { variant: 'quiet', className: 'bk-plain-report', onclick: () => useHouseTemplate() }),
            );
            return;
        }
        const battle = inBattle(state);
        if (state.mode === 'dialogue' || (!any && state.adventure?.lastTalk)) {
            if (!talk) return void ensureTalk();
            const conversation = talk.render(freeFocused);
            if (refusal) conversation?.querySelector('.bk-talk-own')?.prepend(refusal);
            append(choicesBox, conversation);
            if (bkRoot?.dataset.bkDevice === 'phone' || shortLandscape.matches) {
                phoneTalk = talk.pages(conversation);
                if (phoneTalk) element.dataset.bkPagedTalk = 'true';
            }
            if (pointed) scene?.pointTo(choicesBox, pointed);
            return;
        }
        if (!any) return;
        // Pause for a decision when the bag is full.
        const full = !battle && Boolean(state.trade?.held?.length);
        const busy = sending();
        const locked = busy || full;
        const talkRow = !battle && state.choices?.talks?.length ? (talk ? talk.row(state.choices.talks, locked, choose) : void ensureTalk()) : null;
        const shop = !battle && !full ? (state.trade?.shops || []).find(entry => entry.open) : null;
        const shopRow = shop ? h('div', { class: 'bk-shop-row' }, [
            button(`Visit ${shop.name}`, {
                iconName: 'fa-tags',
                className: 'bk-shop-chip',
                dataset: { bkShop: shop.id },
                disabled: busy,
                onclick: async () => {
                    if (sending()) return;
                    const side = await ensureSide();
                    if (!sending()) side?.visitShop(shop.id);
                },
            }),
        ]) : null;
        const bagAlert = full ? h('div', { class: 'bk-bag-alert', role: 'status' }, [
            icon('fa-triangle-exclamation', 'bk-bag-alert-icon'),
            h('p', { class: 'bk-bag-alert-text' }, [
                h('strong', { text: 'Your bag is full.' }),
                ' ',
                h('span', { text: 'Make room or leave the new find behind, then the story carries on.' }),
            ]),
            button('Open Items', {
                variant: 'primary',
                iconName: 'fa-box-open',
                className: 'bk-bag-alert-open',
                onclick: () => {
                    setTab('items');
                    ensureSide().then(() => requestAnimationFrame(() => {
                        const panel = element.querySelector('.bk-bag-full');
                        panel?.scrollIntoView?.({ block: 'nearest' });
                        panel?.querySelector('button:not([disabled])')?.focus({ preventScroll: true });
                    }));
                },
            }),
        ]) : null;
        if (grand()) loadRolls().then(m => m.prefetchRoll(actions?.ensurePlayStyles), () => {});
        const primary = battle && battleView ? offered.filter(choice => choice.card?.default !== false) : offered;
        const confirmable = (node, choice) => {
            if (busy) node.disabled = true;
            if (busy && !submittingFreeAction && choice.id === chosenId) node.dataset.bkState = 'chosen';
            if (confirmId === choice.id) {
                node.dataset.bkConfirm = 'true';
                node.append(h('span', { class: 'bk-confirm-note', text: 'Deadly. Choose it again to confirm.' }));
            }
            return node;
        };
        const plaques = primary.map((choice, index) => {
            const node = plaque(choice, {
                state: locked || (battle && !battleView) ? 'locked' : 'rest',
                onChoose: () => (battle && battleView ? battleView.preview(choice) : choose(choice)),
            });
            node.dataset.bkChoiceIndex = String(index + 1);
            return confirmable(node, choice);
        });
        const routes = battle ? [] : state.choices?.leads || [];
        const leads = routes.length
            ? h('div', { class: 'bk-lead-routes', role: 'group', 'aria-label': 'Lead' }, [
                h('p', { class: 'bk-quiet', text: 'Or find another way past a lead.' }),
                ...routes.map(choice => confirmable(plaque(choice, { state: locked ? 'locked' : 'rest', onChoose: () => choose(choice) }), choice)),
            ])
            : null;
        const deck = battle && battleView
            ? battleView.deck(view, primary.map((choice, index) => ({ choice, node: plaques[index] })), `${state.seq}:${state.choices?.set}`, offered)
            : [h('div', { class: 'bk-plaques', role: 'group', 'aria-label': battle ? 'Battle moves' : 'Choices' }, plaques)];
        const encounter = !battle && state.choices?.encounter
            ? h('div', { class: 'bk-encounter' }, [
                h('p', { class: 'bk-quiet', text: 'Or stand and fight. The battle runs until one side gives way.' }),
                plaque(state.choices.encounter, { state: locked ? 'locked' : 'rest', onChoose: () => choose(state.choices.encounter) }),
            ])
            : null;
        const freeBar = composer?.barControl({ disabled: state.phase !== 'awaiting-choice' || locked || Boolean(state.choices?.finale && !battle) }) || null;
        const speechChip = composer?.speechChip() || null;
        const liveStatus = submittingFreeAction
            ? h('p', { class: 'bk-free-action-status', role: 'status', 'aria-live': 'polite', text: liveProgress?.label || 'Weighing your move...' })
            : !battle && refusal ? refusal : battle && !battleView ? h('p', { class: 'bk-quiet', role: 'status' }, battleLoading ? 'Setting up the battle...' : ['The battle did not load. ', button('Try again', { onclick: () => { loadBattleView(); renderChoices(); } })]) : null;
        choicesBox.append(...(battle
            ? [h('div', { class: 'bk-deck-head' }, [sectionTitle('Your move'), rerollControl(freeBar)]), speechChip, liveStatus, ...deck]
            : state.kamige && scene
                ? [bagAlert, ...scene.sceneChoices({ state, primary, nodes: plaques, talkRow, hearing, reader }), rerollControl(freeBar), speechChip, liveStatus, shopRow, leads, encounter]
                : [sectionTitle('What do you do?'), bagAlert, rerollControl(freeBar), speechChip, liveStatus, talkRow, shopRow, ...deck, leads, encounter]
        ).filter(Boolean));
        pillWanted = true;
        syncPill();
        pill.textContent = choiceCountLabel(primary.length + people);
        if (requestedFocus) {
            const target = choicesBox.querySelector(requestedFocus);
            if (target) {
                target.focus({ preventScroll: true });
                if (typeof target.setSelectionRange === 'function' && target.value != null) {
                    target.setSelectionRange(target.value.length, target.value.length);
                }
            }
        } else if (sayFocused) choicesBox.querySelector('#bk-say-input')?.focus({ preventScroll: true });
        else if (freeFocused) choicesBox.querySelector('#bk-free-action-input')?.focus({ preventScroll: true });
        else if (was) {
            const { choiceId } = was.dataset;
            [...choicesBox.querySelectorAll('button')].find(node => (choiceId ? node.dataset.choiceId === choiceId : node.textContent === was.textContent))?.focus({ preventScroll: true });
        }
        if (setKey !== lastSetKey) {
            if (lastSetKey) cue('choices');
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

    async function renderActBreak(retry = false) {
        if (destroyed || view.state.phase !== 'awaiting-advance') return;
        const key = `${view.state.seq}:${view.state.advance?.act}`;
        if (!retry && actBreak && actBreakKey === key) return;
        if (actBreakLoading && actBreakKey === key) return;
        actBreakKey = key;
        actBreak = null;
        let modules = actBreakModules;
        if (!modules) {
            actBreakLoading = true;
            const run = ++actBreakRun;
            const attempt = actBreakRetry;
            try {
                modules = attempt
                    ? await Promise.all([
                        import(`./act-break.js?retry=${attempt}`),
                        import(`../components/party.js?retry=${attempt}`),
                    ])
                    : await Promise.all([
                        import('./act-break.js'),
                        import('../components/party.js'),
                    ]);
            } catch {
                actBreakRetry += 1;
                if (destroyed || actBreakRun !== run || actBreakKey !== key || view.state.phase !== 'awaiting-advance') return;
                clear(choicesBox);
                actBreak = h('p', { class: 'bk-quiet bk-act-break-error', role: 'status' }, [
                    'The next step did not load. ',
                    button('Try again', {
                        className: 'bk-act-break-retry',
                        onclick: () => { void renderActBreak(true); },
                    }),
                ]);
                choicesBox.append(actBreak);
                if (currentFlow === 'pages') renderStory();
                return;
            } finally {
                if (actBreakRun === run) actBreakLoading = false;
            }
            if (destroyed || actBreakRun !== run || actBreakKey !== key || view.state.phase !== 'awaiting-advance') return;
            actBreakModules = modules;
        }
        const [{ renderActBreak: draw }, { partyPicker }] = modules;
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
                noticeOverlay,
                parkedBanner,
                menuItems,
                tableElement: element,
                gm,
                kittyless,
                api,
                actions,
                getView: () => view,
                getTab: () => tab,
                getBattleView: () => battleView,
                isDestroyed: () => destroyed,
                canRetryOpening: () => isHeld() || canRetryOpening() || canRetryBattle() || canRetryChoices(),
                isRetryBusy: () => battleRetryBusy || choicesRetryBusy,
                onRetryOpening: () => (isHeld() ? resume() : canRetryBattle() ? retryBattle() : canRetryChoices() ? retryChoices() : retryOpening()),
                onShowSheet: showSheet,
                onSetTab: setTab,
                onRefetch: refetch,
                cue,
                say,
                menu,
                menuButton,
                toggleMenu,
                choicesBox,
                storyPages,
                getFlow: () => currentFlow,
                stage,
                stagePlate,
                stageBg,
                stagePropDock,
                primaryActorSlot,
                secondaryActorSlot,
                bkRoot,
                getStageMeta: () => ({ story, shownStageBg, lastResolvedActors, activeBeat, activePageKind }),
                initialProgress: liveProgress,
                isOpeningWaiting,
                onRenderStory: renderStory,
                onUseHouseTemplate: useHouseTemplate,
            });
            sideController.renderSide();
            sideController.renderStrip();
            sideController.renderPartyPips();
            sideController.renderNotice();
            sideController.syncSaveMenuItems();
            sideController.syncParkedBanner();
            sideController.syncStageMotion();
            sideController.renderStageProp(currentStageProp());
            if (isStoryWaiting() || view.state.phase === 'rerolling') renderStory();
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

    function loadBattleView() {
        battleLoading ??= Promise.all([
            import('./battle.js'),
            actions.ensureBattleStyles?.(),
        ]).then(([{ createBattleView }]) => {
            if (destroyed) return;
            battleView = createBattleView({ kittyless, onStance: pickStance, onSheet: () => showSheet('campaign'), onChoose: choose });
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
            if (!destroyed) renderChoices();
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

    const broken = new Map();
    function pictureFailed(url) {
        if (!url || destroyed) return;
        broken.set(url, Date.now() + 2e4);
        renderGm();
    }

    function renderStageActors(gmUrl, expression) {
        const talk = (activePageKind === 'choices' || activePageKind === 'talk' || currentFlow === 'scroll') && talkBeat;
        const beat = activePageKind === 'talk' && activeBeat ? activeBeat : talk || activeBeat;
        const kind = talk || activePageKind === 'talk' ? 'beat' : activePageKind;
        const personaMode = bkRoot?.dataset.bkPersona || 'auto';
        const pictureless = bkRoot?.dataset.bkPictureless === 'true';
        const pcExpr = beat?.role === 'player' ? (beat.expression || 'neutral') : 'neutral';
        const pcSprite = personaSpriteArtOf(view, pcExpr);
        const pcUrl = pcSprite || personaPortraitOf(view);
        const narrated = beat?.tag === 'narrate' && kind === 'beat';
        const present = narrated ? view.state.kamige?.scene?.present : null;
        const narrationCast = present?.map(speaker => speakerOf({ tag: 'say', speaker }, view)) ?? null;
        const { primary: a, secondary: b } = stageActorsForBeat(beat, {
            gm: { name: gmName(gm), portraitUrl: gmUrl || '', isCatArt: gm.frame !== 'portrait', expression },
            persona: { name: personaNameOf(view), portraitUrl: pcUrl, isSpriteArt: Boolean(pcSprite), expression: pcExpr },
            pageKind: kind, kittyless, personaMode, pictureless, narrationCast, talkPartner: talk || null,
        });
        const focus = stageFocusFor(beat, kind, [a, b]);
        lastResolvedActors = { primary: a, secondary: b };
        // Keep the fitted image when an actor changes slots.
        if ((a && a.actorId === secondaryActorSlot.dataset.bkActorId) || (b && b.actorId === primaryActorSlot.dataset.bkActorId)) {
            [primaryActorSlot, secondaryActorSlot] = [secondaryActorSlot, primaryActorSlot];
            [primaryActorImg, secondaryActorImg] = [secondaryActorImg, primaryActorImg];
            primaryActorSlot.classList.replace('bk-actor-secondary', 'bk-actor-primary');
            secondaryActorSlot.classList.replace('bk-actor-primary', 'bk-actor-secondary');
            stageActors.prepend(secondaryActorSlot);
        }
        const art = { view, broken, sprites, failed: pictureFailed, load: (url) => spritesLoading.then(() => !destroyed && sprites?.load(url)) };
        paintActor(primaryActorSlot, primaryActorImg, a, focus[0], art);
        paintActor(secondaryActorSlot, secondaryActorImg, b, focus[1], art);
        const pictured = [!primaryActorSlot.hidden && a, !secondaryActorSlot.hidden && b].filter(Boolean);
        const unpictured = narrationCast?.filter(person => !pictured.some(actor => actor.id === person.id));
        // NVL Overlay fits one picture, but names everyone.
        const oneFrame = narrationCast && pictured.length > 1 && bkRoot?.dataset.bkLayout === 'nvl-overlay';
        const names = (unpictured?.length || oneFrame) && !pictureless ? [...pictured, ...unpictured].map(person => person.name) : [];
        const castKey = names.join('\n');
        stageCast.hidden = !names.length;
        if (castKey !== castNames.dataset.bkPeople) {
            castNames.dataset.bkPeople = castKey;
            castSpace.replaceChildren(...(unpictured?.length ? unpictured.map(person => person.name) : names).map(name => h('span', { text: name })));
            castNames.replaceChildren(...names.map(name => h('span', { text: name })));
        }
        const crest = !narrationCast && a?.monogram && primaryActorSlot.hidden && (a.portraitUrl || !['gm', 'player'].includes(a.role)) ? a : null;
        stageCrest.hidden = !crest;
        const beside = Boolean(crest && b?.role === 'player' && (narrated || kind === 'choices' || bkRoot?.dataset.bkDevice === 'phone'));
        stageActors.dataset.bkCrest = String(beside);
        if (crest && !beside) secondaryActorSlot.hidden = true;
        if (crest && stageCrest.dataset.bkActorId !== crest.actorId) {
            stageCrest.dataset.bkActorId = crest.actorId;
            stageCrest.replaceChildren(h('b', { text: crest.monogram }), h('span', { text: crest.name }));
        }
        // Solo layouts show one figure; pictured Personas take the solo narration spot while initials stay beside the GM.
        const keepB = Boolean(b && (!a || (focus[1] === 'speaking' && !(kind === 'choices' && b.role === 'player'))));
        const soloNarrationPersona = Boolean(narrated && !narrationCast && a?.role === 'gm' && b?.role === 'player' && b?.portraitUrl);
        primaryActorSlot.dataset.bkSolo = keepB || soloNarrationPersona ? 'drop' : 'keep';
        secondaryActorSlot.dataset.bkSolo = keepB || narrated || beside ? 'keep' : 'drop';
        stageActors.dataset.bkDuo = String(Boolean(a && b));
        Object.assign(stage.dataset, {
            bkHasPrimaryActor: String(Boolean(a)),
            bkHasSecondaryActor: String(Boolean(b)),
            bkAside: String(beat?.tag === 'aside'),
            bkActorRole: a?.role || '',
            bkPersonaVisible: String([a, b].some(actor => actor?.role === 'player')),
        });
        syncStageMotion();
    }

    const syncStageMotion = (isHistory = false) => (sideController ? sideController.syncStageMotion(isHistory) : ensureSide());

    function currentStageProp() {
        if (isStoryWaiting() && liveProp) return liveProp;
        const newest = latestTurn(view);
        if (newest?.prop) return newest.prop;
        if (!Array.isArray(view.state?.turns) || view.state.turns.length === 0) {
            return view.state?.opening?.prop || null;
        }
        return null;
    }

    const renderStageProp = () => {
        if (bkRoot) bkRoot.dataset.bkStyledObjects = view.state?.table?.story?.styledObjects === false ? 'off' : 'on';
        return sideController ? sideController.renderStageProp(currentStageProp()) : ensureSide();
    };

    function renderGm() {
        const activeSprites = view.frozen?.gm?.sprites || gm.sprites;
        const appKey = view?.art?.gmAppearance?.appearanceKey || '';
        if (stage.dataset.bkGmAppearance !== appKey) {
            stage.dataset.bkGmAppearance = appKey;
            const live = new Set(distinctSprites(activeSprites));
            for (const [u, img] of [...faces.entries()]) if (!live.has(u)) { img.removeAttribute('src'); img.remove(); faces.delete(u); }
        }
        const expression = activeBeatExpression || expressionFor(view);
        const shown = spriteFor(activeSprites, expression);
        if (shown) addFace(shown);
        for (const [url, image] of faces) {
            image.hidden = url !== shown;
        }
        if (!faces.size) emptyCrest();
        stage.dataset.bkExpression = expression;
        fetchAhead();
        renderStageActors(shown, expression);
        renderStageProp();
    }

    function emptyCrest() {
        clear(crestDisc);
        crestDisc.append(fallbackCrestIcon());
        crestDisc.dataset.bkPortrait = 'false';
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
        if (!faces.size) emptyCrest();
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

    spritesLoading = import('../components/sprite-cache.js').then((module) => {
        if (destroyed) return;
        sprites = module.createSpriteCache();
        fetchAhead();
    }).catch(() => {});

    let renderedStateKey = '';
    let seenLevel = view.state.levels?.latest?.key;
    /** The drawing that suits the stage's shape; nothing until the stage has one. */
    function drawingFor(wide, upright) {
        if (!upright) return wide || '';
        if (!stage.clientWidth && stageShape) return null;
        return stage.clientHeight > stage.clientWidth ? upright : wide;
    }

    function syncMoment() {
        if (moments || !view.moment) {
            moments?.update(view, choosing || submittingFreeAction);
            return;
        }
        momentsLoading ??= Promise.all([import('../components/moment.js'), actions?.ensurePlayStyles?.()]).then(([{ createMomentStage }]) => {
            if (destroyed) return;
            moments = createMomentStage({ stage, campaignId: view.id, announce: say, pick: moment => drawingFor(moment.url, moment.uprightUrl) });
            moments.update(view, choosing || submittingFreeAction);
        }).catch(() => { momentsLoading = null; });
    }

    function update(next) {
        if (destroyed || !next?.state) return;
        if (next.state.seq < view.state.seq) return;
        const openingPending = Boolean(next.storyteller?.openingPending);
        const stateKey = [
            next.state.seq,
            next.state.phase,
            next.state.status,
            openingPending ? 'opening' : 'ready',
            next.state.parked ? 'parked' : 'live',
            next.save?.used ? 'saved' : 'unsaved',
            next.save?.canSave ? 'cansave' : 'nosave',
            next.save?.canLoad ? 'canload' : 'noload',
            next.state.castPriority,
            next.state.adventure?.writing,
            next.chatroom?.enabled,
            next.frozen?.webSearch,
        ].join(':');
        const sameState = stateKey === renderedStateKey;
        view = next;
        renderedStateKey = stateKey;
        paintArtBadge(Number(view.artJobs?.pendingCount) || 0);
        renderNotice();
        syncMoment();
        hearing?.refresh();
        reader?.refreshParty();
        if (sameState) return void bonds?.sync();
        cue('view', view);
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
        checkLevel();
    }

    function checkLevel() {
        bonds?.refresh(destroyed || choosing || rolling || isStoryWaiting());
        const up = view.state.levels?.latest;
        if (destroyed || choosing || rolling || !up || up.key === seenLevel || isStoryWaiting()) return;
        seenLevel = up.key;
        cue('level-up');
        if (!up.atActEnd) import('../components/level-up-card.js').then(m => destroyed || m.showLevelUp(element, up, say), () => {});
    }

    function setLayout({ layout, device } = {}) {
        const deviceChanged = device && device !== element.dataset.bkDevice;
        if (layout) element.dataset.bkLayout = layout;
        if (device) element.dataset.bkDevice = device;
        syncSafeLookControl();
        if (deviceChanged) renderChoices();
        renderStory();
        renderGm();
    }
    const onShortLandscape = () => {
        renderChoices();
        renderStory();
    };
    shortLandscape.addEventListener?.('change', onShortLandscape);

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

    const onKey = event => sideController?.onKey(event);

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
    Promise.all([actions?.ensurePlayStyles?.(), import('../components/roll-card.js')]).then(() => !destroyed && renderStory(), () => {});
    follower = sealed ? null : followCampaign(api, view.id, {
        onView: next => update(next),
        onProgress: progress => setProgress(progress),
        onRouteNotice: notice => {
            if (!destroyed && notice?.message) {
                sideController?.setWorkingNotice(notice.message);
                say(notice.message);
            }
        },
        onStoryEvent: event => {
            if (destroyed || !event) return;
            pushLiveStoryEvent(event);
        },
        onArtProgress: info => {
            if (destroyed || !info) return;
            const pending = Number(info.pendingCount) || 0;
            paintArtBadge(pending);
            if (pending > 0 || info.status === 'done' || info.status === 'failed') follower?.poke();
            if (info.status === 'done') {
                say('New artwork is ready.');
            } else if (info.status === 'failed' && info.error) {
                say(info.error);
            }
        },
        onRoom: room => sideController?.syncRoom(room),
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
            actBreak = null;
            actBreakKey = '';
            actBreakLoading = false;
            actBreakRun += 1;
            clearPress();
            owed = false;
            heldStory = false;
            pendingFocus = null;
            rolls?.cancelRoll();
            document.removeEventListener('visibilitychange', onVisibilityChange);
            shortLandscape.removeEventListener?.('change', onShortLandscape);
            const root = document.getElementById('bk-root');
            if (root) {
                delete root.dataset.bkMode;
                root.querySelector('.bk-prop-drawer-overlay')?.remove();
            }
            liveStory?.clear();
            liveStory = null;
            liveQueue.length = 0;
            liveProp = null;
            battleView?.destroy?.();
            sideController?.destroyStageMotion();
            moments?.destroy();
            stageShape?.disconnect();
            topbarFit?.disconnect();
            stripFit?.disconnect();
            reader?.destroy();
            bonds?.destroy();
            storyPages.destroy();
            choicesWatch?.disconnect();
            follower?.close();
            composer?.close();
        },
    });
}
