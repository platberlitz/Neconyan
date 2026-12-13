import { button, clear, h, icon, sectionTitle } from '../ui.js';
import { followCampaign, isWaiting } from '../session.js';
import { plaque } from '../components/plaque.js';
import { sheetPanel } from '../components/sheet.js';
import { distinctSprites, expressionFor, gmName, spriteFor } from '../shared/gm-face.js';
import { personaNameOf, personaPortraitOf, stageActorsForBeat } from '../shared/beats.js';
import { setImageSource } from '../../loaded-images.js';
import { logPages } from '../components/world-status.js';
import { createStoryPages } from './story-pages.js';
import {
    choiceCountLabel,
    chosenChoice,
    clockLine,
    rerollLabel,
    rulingSummary,
    statusLabel,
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

function compactVitals(view) {
    const sheet = view.state.sheet;
    const now = Number(sheet.health?.now) || 0;
    const max = Number(sheet.health?.max) || 0;
    return h('span', {
        class: 'bk-strip-vitals',
        text: `Health ${now} of ${max}`,
        dataset: { bkWidget: 'vitals', bkSurface: max > 0 && now <= max * 0.25 ? 'true' : 'false' },
    });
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
    let logPage = '';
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

    function syncSaveMenuItems() {
        const save = view.save || null;
        if (!actions.saveCampaign || !save) {
            saveOnceItem.hidden = true;
        } else {
            saveOnceItem.hidden = false;
            const labelEl = saveOnceItem.querySelector('span');
            if (save.damaged) {
                if (labelEl) labelEl.textContent = 'Save unavailable';
                saveOnceItem.disabled = true;
                saveOnceItem.dataset.bkSaveState = 'damaged';
            } else if (save.used) {
                if (labelEl) labelEl.textContent = 'Save used';
                saveOnceItem.disabled = true;
                saveOnceItem.dataset.bkSaveState = 'used';
            } else {
                if (labelEl) labelEl.textContent = 'Save once';
                saveOnceItem.disabled = !save.canSave || Boolean(view.state?.parked);
                saveOnceItem.dataset.bkSaveState = save.canSave ? 'ready' : 'not-ready';
            }
        }
        if (!actions.loadSave || !save?.canLoad) {
            loadSaveItem.hidden = true;
            loadSaveItem.disabled = true;
        } else {
            loadSaveItem.hidden = false;
            loadSaveItem.disabled = false;
            const labelEl = loadSaveItem.querySelector('span');
            if (labelEl) labelEl.textContent = Number.isInteger(save.turn) ? `Load save (Turn ${save.turn})` : 'Load save';
        }
    }

    const menu = h('div', { class: 'bk-menu', role: 'menu', hidden: true }, [
        actions.studio ? button('Table Studio', {
            iconName: 'fa-palette',
            className: 'bk-menu-item bk-studio-open',
            role: 'menuitem',
            onclick: () => {
                toggleMenu(false);
                actions.studio();
            },
        }) : null,
        actions.assetStudio ? button('Sprite & Background Studio', {
            iconName: 'fa-wand-magic-sparkles',
            className: 'bk-menu-item bk-asset-studio-open',
            role: 'menuitem',
            onclick: () => {
                toggleMenu(false);
                actions.assetStudio();
            },
        }) : null,
        !sealed ? button('Create scene art', {
            iconName: 'fa-image',
            className: 'bk-menu-item',
            role: 'menuitem',
            onclick: async () => {
                toggleMenu(false);
                try {
                    await api.generateCampaignAsset(view.id, { kind: 'background', slot: 'scene', backgroundJob: true });
                    announcer.textContent = 'Queued scene artwork in the background.';
                } catch (err) {
                    announcer.textContent = err?.message || 'Could not queue scene artwork.';
                }
            },
        }) : null,
        actions.artPacks ? button('Art Packs', {
            iconName: 'fa-images',
            className: 'bk-menu-item bk-art-open',
            role: 'menuitem',
            onclick: () => {
                toggleMenu(false);
                actions.artPacks(view.art?.sceneBgChapter || '');
            },
        }) : null,
        button('Story log', {
            iconName: 'fa-book',
            className: 'bk-menu-item bk-relog-menu-open',
            role: 'menuitem',
            onclick: () => {
                toggleMenu(false);
                openStoryLog(menuButton);
            },
        }),
        saveOnceItem,
        loadSaveItem,
        actions.safeLook ? button('Safe look / Reset CSS', {
            iconName: 'fa-shield-halved',
            className: 'bk-menu-item bk-menu-safe-look',
            role: 'menuitem',
            onclick: () => {
                toggleMenu(false);
                actions.safeLook();
                syncSafeLookControl();
                announcer.textContent = 'Switched to Safe look. Custom CSS is paused.';
            },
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
        const isParked = Boolean(view.state?.parked);
        parkedBanner.hidden = !isParked;
        element.dataset.bkParked = isParked ? 'true' : 'false';
        if (!isParked) {
            clear(parkedBanner);
            return;
        }
        clear(parkedBanner);
        parkedBanner.append(
            h('span', { class: 'bk-parked-banner-text', text: 'This adventure is waiting while another takes its seat. You can read it here, or resume it to play.' }),
            actions.activateCampaign
                ? button('Resume', {
                    variant: 'primary',
                    iconName: 'fa-play',
                    className: 'bk-parked-resume',
                    onclick: event => actions.activateCampaign({
                        id: view.id,
                        title: view.world?.title || view.title || 'Untitled',
                        seq: view.state.seq,
                        revision: view.save?.revision || 0,
                    }, event.currentTarget),
                })
                : null,
        );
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
        if (id === 'journal' && !logPages(view).length) id = 'story';
        tab = id;
        element.dataset.bkTab = id;
        element.dataset.bkDrawer = id === 'story' ? 'closed' : id;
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
        if (view.state.phase !== 'awaiting-choice' || submittingFreeAction) return false;
        const cleaned = String(freeActionText ?? '').trim();
        if (!cleaned) return false;
        const said = composer ? composer.takeSpeech() : { ok: true, spoken: null };
        if (!said.ok) {
            announcer.textContent = said.reason;
            choicesBox.querySelector('#bk-say-input')?.focus();
            return false;
        }
        confirmId = '';
        submittingFreeAction = true;
        composer?.setBusy(true);
        for (const node of choicesBox.querySelectorAll('.bk-plaque')) {
            node.dataset.bkState = 'locked';
            node.disabled = true;
        }
        liveProgress = { phase: 'calling', label: 'Weighing your move...' };
        announcer.textContent = 'Weighing your move...';
        renderChoices();
        const sentSeq = view.state.seq;
        const body = { seq: sentSeq, freeAction: cleaned };
        if (said.spoken) body.say = said.spoken;
        const changed = stanceChanges();
        if (changed) body.stances = changed;
        const result = await intent(() => api.choose(view.id, body));
        submittingFreeAction = false;
        composer?.setBusy(false);
        if (!result) {
            liveProgress = null;
            renderChoices();
            return false;
        }
        composer?.sent();
        const settled = view.state.seq > sentSeq && view.state.phase === 'awaiting-choice';
        const callout = result.callout || result.ruling?.callout || null;
        if (settled) {
            liveProgress = null;
        } else if (callout) {
            liveProgress = { phase: 'calling', label: `${gmName(gm)} spots a tall tale...` };
            if (workingCard) workingCard.setProgress(liveProgress);
        }
        renderChoices();
        if (result.battle?.report) {
            if (callout) {
                announcer.textContent = `${gmName(gm)} calls out the attempt. ${result.battle.result ? `The battle is over: ${result.battle.result.replace(/-/g, ' ')}.` : 'Round resolved.'}`;
            } else {
                announcer.textContent = result.battle.result ? `The battle is over: ${result.battle.result.replace(/-/g, ' ')}.` : 'Round resolved.';
            }
            return true;
        }
        if (result.ruling || callout) {
            const turnNum = result.ruling?.turn ?? (Number(view.state.turn) || 0) + 1;
            const freeChoice = result.ruling?.freeAction || { text: cleaned, origin: 'free-action' };
            const alreadyShown = Number(latestTurn(view)?.n || 0) >= turnNum;
            const rulingData = {
                ...(result.ruling || {}),
                n: turnNum,
                chosen: result.ruling?.chosen || freeChoice.id || 'free-action',
                freeAction: freeChoice,
                callout,
                spoken: said.spoken,
                choiceSets: [],
            };
            announceRuling(turnNum, rulingData, freeChoice);
            if (!alreadyShown) {
                pendingRuling = rulingData;
                renderStory();
            }
        }
        return true;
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
        const confirmed = await actions.confirm({
            title: 'Forfeit this campaign?',
            text: 'The story ends here and goes to the Hall of Records. This cannot be rewound, edited or restarted.',
            ok: 'Forfeit',
        });
        if (!confirmed || destroyed) return;
        await intent(() => api.forfeit(view.id, { seq: view.state.seq, confirm: 'forfeit' }));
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

    function renderStrip() {
        const state = view.state;
        const limits = view.frozen?.limits || {};
        const choosing = state.phase === 'awaiting-choice' || state.phase === 'rerolling';
        clear(strip);
        const winds = Number(state.sheet?.secondWinds);
        const statuses = Array.isArray(state.sheet?.statuses) ? state.sheet.statuses : [];
        strip.append(...[
            compactVitals(view),
            h('span', {
                class: 'bk-strip-clock',
                text: clockLine('Doom', state.clocks?.doom),
                dataset: { bkWidget: 'clocks', bkSurface: clockUrgent(state.clocks?.doom) ? 'true' : 'false' },
            }),
            Number.isFinite(winds) ? h('span', { class: 'bk-strip-winds', text: `Second Winds ${winds}`, dataset: { bkWidget: 'second-winds' } }) : null,
            statuses.length ? h('span', { class: 'bk-strip-statuses', text: statuses.map(entry => entry?.label || statusLabel(entry?.id)).join(', '), dataset: { bkWidget: 'statuses' } }) : null,
            choosing ? h('span', { class: 'bk-strip-reroll', text: rerollLabel(state.choices, { tier: view.frozen?.tier, rerollsPerTurn: limits.rerollsPerTurn ?? 1 }), dataset: { bkWidget: 'reroll-counter' } }) : null,
        ].filter(Boolean));
    }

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
        const state = view.state;
        const names = namesFor(view);
        const turns = Array.isArray(state.turns) ? state.turns : [];
        if (pendingRuling && turns.some(turn => turn.n === pendingRuling.n)) {
            pendingRuling = null;
        }
        const workingNode = syncWorkingCard();
        if (currentFlow === 'scroll') {
            if (choicesBox.parentNode !== manuscript) manuscript.append(choicesBox);
            if (!scrollModule) {
                loadScrollModule();
                return;
            }
            scrollModule.renderScrollStory({
                story,
                view,
                names,
                speaker: speakerFor(view),
                pendingRuling,
                rolledShown,
                setRolledShown: n => { rolledShown = n; },
                clearPending: () => { pendingRuling = null; },
                battleView,
                isOpeningWaiting: isOpeningWaiting(),
                scroller,
                workingNode,
            });
            return;
        }
        if (storyPages.element.parentNode !== story) {
            clear(story);
            story.append(storyPages.element);
        }
        storyPages.render({
            view,
            names,
            pendingRuling,
            rolledShown,
            setRolledShown: n => { rolledShown = n; },
            clearPending: () => { pendingRuling = null; },
            isOpeningWaiting: isOpeningWaiting(),
            hasChoices: choicesBox.childNodes.length > 0,
            battleView,
            workingNode,
        });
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
        const { renderActBreak: draw } = await import('./act-break.js');
        if (destroyed || actBreakKey !== key || view.state.phase !== 'awaiting-advance') return;
        clear(choicesBox);
        actBreak = draw(view, { onAdvance: advance, onParty: setParty });
        choicesBox.append(actBreak);
        if (currentFlow === 'pages') renderStory();
    }

    function avatarPanel(avatar) {
        const name = String(avatar.name || gmName(gm));
        const rows = avatar.alive
            ? [
                h('li', { text: `Health ${avatar.health.now} of ${avatar.health.max}` }),
                h('li', { text: avatar.assist.max ? `Help left: ${avatar.assist.left} of ${avatar.assist.max}` : 'Cannot help on this difficulty' }),
            ]
            : [h('li', { text: 'Fallen. They will not return.' })];
        return h('section', { class: 'bk-avatar', 'aria-label': 'Your Game Master in the story', dataset: { bkAlive: String(Boolean(avatar.alive)) } }, [
            sectionTitle('Beside you'),
            h('strong', { class: 'bk-avatar-name', text: name, 'data-i18n-ignore': 'true' }),
            h('ul', { class: 'bk-avatar-stats' }, rows),
        ]);
    }

    let partyMod = null;
    let partyLoading = null;

    function hasPartyMembers(party) {
        if (!party) return false;
        const members = Array.isArray(party) ? party : party.members;
        if (Array.isArray(members)) return members.length > 0;
        if (members && typeof members === 'object') return Object.keys(members).length > 0;
        return false;
    }

    function ensurePartyPanel() {
        if (partyMod) return;
        partyLoading ??= import('../components/party.js').then(mod => {
            partyMod = mod;
            if (!destroyed) renderSide();
        }).catch(() => {
            partyLoading = null;
        });
    }

    function renderSide() {
        const previous = [...sheetHolder.childNodes];
        clear(sheetHolder);
        if (inBattle(view.state) && battleView) {
            sheetHolder.append(button('Battle sheet', { iconName: 'fa-hand-fist', className: 'bk-sheet-switch', onclick: () => showSheet('battle') }));
        }
        sheetHolder.append(sheetPanel(view, { kittyless, previous, people: true }));
        const avatar = view.state.avatar;
        if (avatar) sheetHolder.append(avatarPanel(avatar));
        if (hasPartyMembers(view.state.party)) {
            if (partyMod) {
                const party = partyMod.partyPanel(view.state.party);
                if (party) sheetHolder.append(party);
            } else {
                ensurePartyPanel();
            }
        }
        renderLog();
    }

    // The Journal tab holds the views kept at setup: the Journal and Clues, the Cast and the Map.
    let trackersMod = null;
    let trackersLoading = null;

    function ensureTrackers() {
        if (trackersMod) return;
        trackersLoading ??= import('../components/trackers.js').then(mod => {
            trackersMod = mod;
            if (!destroyed) renderLog();
        }).catch(() => {
            trackersLoading = null;
        });
    }

    function renderLog() {
        const pages = logPages(view);
        if (!pages.some(page => page.id === logPage)) logPage = pages[0]?.id || '';
        journal.hidden = !pages.length;
        const journalTab = tabButtons.find(node => node.dataset.bkTab === 'journal');
        if (journalTab) journalTab.hidden = !pages.length;
        if (!pages.length && tab === 'journal') setTab('story');
        clear(logTabs);
        logTabs.hidden = pages.length < 2;
        logTabs.append(...pages.map(page => h('button', {
            type: 'button',
            class: 'bk-gm-tab bk-log-tab',
            role: 'tab',
            'aria-selected': String(page.id === logPage),
            'aria-controls': 'bk-log-body',
            dataset: { bkLogTab: page.id },
            onclick: () => showLogPage(page.id),
        }, [icon(page.icon), h('span', { text: page.label })])));
        if (!pages.length) {
            logBody.replaceChildren();
            return;
        }
        if (!trackersMod) {
            ensureTrackers();
            return;
        }
        const draw = { notes: trackersMod.notesPanel, cast: trackersMod.castPanel, map: trackersMod.mapPanel }[logPage];
        const drawOpts = logPage === 'cast'
            ? { api, onPriorityChange: () => { void refetch(); } }
            : undefined;
        logBody.replaceChildren(...(draw ? [draw(view, drawOpts)] : []));
        logBody.setAttribute('aria-label', pages.find(page => page.id === logPage)?.label || 'Journal');
    }

    function showLogPage(id) {
        logPage = id;
        renderLog();
        logTabs.querySelector(`[data-bk-log-tab="${id}"]`)?.focus({ preventScroll: true });
    }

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
            delete slot.dataset.bkRole;
            delete slot.dataset.bkKind;
            return;
        }
        setImageSource(img, actor.portraitUrl);
        slot.hidden = false;
        slot.dataset.bkActorState = actor.state || 'active';
        slot.dataset.bkRole = actor.role || 'gm';
        slot.dataset.bkKind = actor.isCatArt ? 'sprite' : 'portrait';
        slot.dataset.bkSpeaker = actor.id || actor.role || 'gm';
    }

    function renderStageActors(gmUrl, expression) {
        const resolved = stageActorsForBeat(activeBeat, {
            gm: {
                name: gmName(gm),
                portraitUrl: gmUrl || '',
                isCatArt: gm.frame !== 'portrait',
                expression,
            },
            previousOther: previousOtherActor,
            pageKind: activePageKind,
            kittyless,
        });
        previousOtherActor = resolved.nextOther;
        applyActorSlot(primaryActorSlot, primaryActorImg, resolved.primary);
        applyActorSlot(secondaryActorSlot, secondaryActorImg, resolved.secondary);
        stage.dataset.bkHasPrimaryActor = resolved.primary ? 'true' : 'false';
        stage.dataset.bkHasSecondaryActor = resolved.secondary ? 'true' : 'false';
        stage.dataset.bkActorRole = resolved.primary?.role || '';
    }

    function renderPartyPips() {
        const sheet = view.state?.sheet;
        const tiles = [];
        const pcNow = Number(sheet?.health?.now) || 0;
        const pcMax = Number(sheet?.health?.max) || 0;
        const pcRatio = pcMax > 0 ? Math.max(0, Math.min(100, Math.round((pcNow / pcMax) * 100))) : 100;
        const pcUrl = personaPortraitOf(view);
        const pcName = personaNameOf(view);
        tiles.push({ name: pcName, url: pcUrl, ratio: pcRatio, low: pcMax > 0 && pcNow <= pcMax * 0.25 });
        const rawParty = view.state?.party;
        const members = Array.isArray(rawParty)
            ? rawParty
            : [...(rawParty?.active ?? []), ...(rawParty?.reserve ?? [])];
        const actorSprites = view.art?.actorSprites || {};
        for (const member of members.slice(0, 2)) {
            const mNow = Number(member?.health?.now);
            const mMax = Number(member?.health?.max);
            const hasHp = Number.isFinite(mNow) && Number.isFinite(mMax) && mMax > 0;
            const ratio = hasHp ? Math.max(0, Math.min(100, Math.round((mNow / mMax) * 100))) : 100;
            const rawUrl = (typeof member?.portrait === 'string' && member.portrait)
                || (member?.id ? (actorSprites[`party:${member.id}`] || actorSprites[member.id] || '') : '');
            const url = rawUrl && !rawUrl.startsWith('/') && rawUrl.startsWith('api/') ? `/${rawUrl}` : rawUrl;
            tiles.push({
                name: String(member?.name || 'Ally'),
                url,
                ratio,
                low: hasHp && mNow <= mMax * 0.25,
            });
        }
        clear(partyPips);
        for (const tile of tiles) {
            const media = tile.url
                ? (() => {
                    const img = h('img', { class: 'bk-pip-portrait', alt: '', decoding: 'async', draggable: 'false' });
                    setImageSource(img, tile.url);
                    return img;
                })()
                : h('span', { class: 'bk-pip-mono', text: tile.name.slice(0, 2).toUpperCase() });
            const fill = h('span', { class: 'bk-pip-fill' });
            fill.style.width = `${tile.ratio}%`;
            partyPips.append(h('div', {
                class: 'bk-pip-tile',
                dataset: { bkLow: tile.low ? 'true' : 'false' },
            }, [
                media,
                h('span', { class: 'bk-pip-bar' }, [fill]),
            ]));
        }
    }

    function renderGm() {
        const activeSprites = view.frozen?.gm?.sprites || gm.sprites;
        const expression = (currentFlow === 'pages' && activeBeatExpression) ? activeBeatExpression : expressionFor(view);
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

    let storytellerMod = null;
    let storytellerLoading = null;
    let noticeKey = '';

    function ensureStorytellerNotice() {
        if (storytellerMod) return;
        storytellerLoading ??= import('../components/storyteller.js').then(mod => {
            storytellerMod = mod;
            noticeKey = '';
            if (!destroyed) renderNotice();
        }).catch(() => {
            storytellerLoading = null;
        });
    }

    function renderNotice() {
        const notice = view.storyteller?.notice ?? null;
        const allowRetry = canRetryOpening();
        const key = notice ? `${notice.step}:${notice.reason}:${allowRetry ? 'retry' : 'plain'}` : '';
        if (key === noticeKey) return;
        noticeKey = key;
        clear(noticeHost);
        if (!notice) return;
        if (!storytellerMod) {
            ensureStorytellerNotice();
            return;
        }
        const card = storytellerMod.storytellerNotice(notice, {
            onSettings: actions.studio ? () => actions.studio('storyteller') : null,
            onRetry: allowRetry ? () => retryOpening() : null,
        });
        if (card) noticeHost.append(card);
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
            workingCard?.setStream(event);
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
            if (root) delete root.dataset.bkMode;
            workingCard?.destroy();
            workingCard = null;
            storyPages.destroy();
            choicesWatch?.disconnect();
            follower?.close();
            composer?.close();
        },
    });
}
