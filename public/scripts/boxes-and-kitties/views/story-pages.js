import { keepLoadedImages, setImageSource } from '../../loaded-images.js';
import { button, h } from '../ui.js';
import { createPager } from '../components/pager.js';
import { renderAside, renderBubble } from '../components/bubble.js';
import { tray } from '../components/tray.js';

const lazyMods = {};
function lazySlot(key, load, make) {
    const mod = lazyMods[key];
    if (mod) return make(mod);
    const slot = h('div', { class: 'bk-tg-slot' });
    load().then((m) => {
        lazyMods[key] = m;
        const node = make(m);
        if (node) slot.replaceChildren(node);
    }).catch(() => {});
    return slot;
}
const renderTropeCardSlot = (report, { showCard = true } = {}) => (report && showCard !== false ? lazySlot('tg', () => import('../components/trope-guard-card.js'), m => m.renderTropeGuardCard(report, { showCard })) : null);
const shortNote = s => s && h('p', { class: 'bk-quiet bk-shortfall', text: `Shorter than asked: ${s.words} of ${s.targetWords} words, ${s.exchanges} of ${s.minExchanges} exchanges.` });
const pageCitations = sources => (Array.isArray(sources) && sources.length ? lazySlot('cite', () => import('./story-scroll.js'), m => m.webCitations(sources)) : null);
import {
    beatsForLines,
    beatsForOpening,
    beatsForTurn,
    collectPortraitUrls,
    hasPersonaSpriteArt,
    paginateBeats,
    personaNameOf,
    personaSpriteOf,
    phoneCharLimitForPreset,
} from '../shared/beats.js';

export function pendingPage(view, pending, ruling, kittyless, allBeats) {
    const beat = pending.spoken ? {
        kind: 'spoken', tag: 'player', role: 'player', speakerId: 'pc',
        speakerName: personaNameOf(view), roleLabel: 'Your character', expression: 'neutral',
        portraitUrl: personaSpriteOf(view, 'neutral'), isSpriteArt: hasPersonaSpriteArt(view),
        isCatArt: false, text: pending.spoken, badge: 'You said', badgeTone: 'player',
    } : undefined;
    if (beat) allBeats.push(beat);
    return {
        kind: 'beat',
        label: beat ? beat.speakerName : 'Resolving turn',
        beat,
        node: h('div', { class: 'bk-page-inner bk-entry is-pending', dataset: { turn: String(pending.n) }, 'data-i18n-ignore': 'true' }, [ruling, beat && renderBubble(beat, { kittyless })].filter(Boolean)),
    };
}

export function latestTurn(view) {
    const turns = Array.isArray(view?.state?.turns) ? view.state.turns : [];
    return turns.reduce((last, turn) => (Number(turn.n) > Number(last?.n || 0) ? turn : last), null);
}

/** Table page-turn flow: one speaker beat per page, then the Choices page. */
export function createStoryPages({
    choicesBox,
    kittyless = false,
    onBeatChange,
    onOpenLog,
} = {}) {
    let lastContentKey = '';
    let lastBaseKey = '';
    let drawn = [];
    let returnToChoices = false;
    let choicesPageIndex = -1;
    let activeLayout = '';
    let activeDevice = '';
    let lastRenderArgs = null;
    const warmImages = new Map();

    function warmPortraitUrls(urls) {
        const keep = new Set(urls);
        for (const key of [...warmImages.keys()]) {
            if (!keep.has(key)) warmImages.delete(key);
        }
        for (const url of keep) {
            if (!url || warmImages.has(url)) continue;
            const img = h('img', { alt: '', decoding: 'async' });
            setImageSource(img, url);
            warmImages.set(url, img);
        }
    }

    function currentPaginationLimit() {
        const root = document.getElementById('bk-root');
        const device = activeDevice || root?.dataset?.bkDevice || 'desktop';
        const layout = activeLayout || root?.dataset?.bkLayout || 'storybook-folio';
        if (device !== 'phone') return 0;
        return phoneCharLimitForPreset(layout);
    }

    function paginateIfNeeded(beats) {
        const limit = currentPaginationLimit();
        return limit > 0 ? paginateBeats(beats, { maxChars: limit }) : beats;
    }

    const logBtn = button('Log', {
        variant: 'menu',
        iconName: 'fa-book-open',
        className: 'bk-relog-btn',
        'aria-label': 'Read the story so far',
        onclick: () => onOpenLog?.(logBtn),
    });

    const toChoicesBtn = button('Choices', {
        variant: 'menu',
        iconName: 'fa-forward-step',
        className: 'bk-to-choices-btn',
        hidden: true,
        onclick: () => goToChoices(),
    });

    const choicesPage = h('div', { class: 'bk-page-inner bk-page-choices' });
    let lastPage = 0;
    const pager = createPager({
        label: 'Story pages',
        className: 'bk-story-pager',
        extraControls: [logBtn, toChoicesBtn],
        onChange: (index, item) => {
            syncJumpButton(index);
            if (item?.kind === 'choices') {
                const slide = choicesBox?.closest('.bk-page--choices');
                if (slide) slide.scrollTop = 0;
            }
            onBeatChange?.(item?.beat ?? null, item?.kind ?? 'beat', index - lastPage);
            lastPage = index;
        },
    });

    function syncJumpButton(index = pager.index()) {
        const hasChoicesAhead = choicesPageIndex > 0 && index < choicesPageIndex;
        toChoicesBtn.hidden = !hasChoicesAhead;
    }

    function goToChoices({ instant = false } = {}) {
        if (choicesPageIndex >= 0) {
            pager.go(choicesPageIndex, { instant });
            return true;
        }
        return false;
    }

    function isOnChoicesPage() {
        return pager.current()?.kind === 'choices';
    }

    function setDockWorking(node, compact) {
        if (!node) { pager.setDock(null); return; }
        node.classList.toggle('bk-working-compact', Boolean(compact));
        if (compact) node.dataset.bkCompact = 'true';
        else delete node.dataset.bkCompact;
        pager.setDock(compact ? node : null);
    }

    function render(args) {
        lastRenderArgs = args;
        const {
            view,
            names,
            pendingRuling,
            rolledShown,
            setRolledShown,
            clearPending,
            isOpeningWaiting,
            hasChoices,
            battleView = null,
            workingNode = null,
            liveStory = null,
        } = args;
        const state = view.state;
        const turns = Array.isArray(state.turns) ? state.turns : [];
        const battle = state?.mode === 'battle' && state.battle ? state.battle : null;
        const pages = [];
        const allBeats = [];
        const wasOnChoices = isOnChoicesPage();
        const pageLimit = currentPaginationLimit();
        let contentKey = '';
        let baseKey = '';
        let dockWorking = false;

        const shortReport = document.getElementById('bk-root')?.dataset?.bkBReport === 'short';
        const showTropeCard = state.table?.tropeGuard?.showCard !== false;

        function addWorking(label) {
            if (!workingNode) return;
            if (pages.length > 0) dockWorking = true;
            else pages.push({ kind: 'working', label, node: h('div', { class: 'bk-page-inner bk-page-working' }, [workingNode]) });
        }
        function pushBeats(cls, list, { prefix, suffix = [], dataset } = {}) {
            allBeats.push(...list);
            let main = null;
            list.forEach((beat, i) => {
                const aside = beat.tag === 'aside';
                const props = { class: `bk-page-inner ${cls}${aside ? ' bk-page-inner--aside' : ''}`, 'data-i18n-ignore': 'true' };
                if (dataset || aside) props.dataset = aside ? { ...dataset, bkAsideSide: beat.role === 'player' ? 'end' : 'start' } : dataset;
                const body = aside ? renderAside(beat, main, { kittyless }) : [renderBubble(beat, { kittyless })];
                if (!aside) main = beat;
                pages.push({
                    kind: 'beat',
                    label: beat.speakerName,
                    beat,
                    node: h('div', props, [i === 0 ? prefix : null, ...body, ...(i === list.length - 1 ? suffix : [])].filter(Boolean)),
                });
            });
        }

        const liveBuilt = liveStory?.buildPages?.({
            view, state, battle, battleView, isOpeningWaiting, pendingRuling,
            shortReport, tray, names, rolledShown, setRolledShown, allBeats, pageLimit,
        }) || null;

        if (liveBuilt) {
            pages.push(...liveBuilt.pages);
            baseKey = liveBuilt.baseKey;
            contentKey = liveBuilt.contentKey;
            dockWorking = Boolean(liveBuilt.dockWorking && workingNode);
        } else if (battle) {
            const combined = [...(battleView?.reportBeats?.(view, { short: shortReport }) || []), ...paginateIfNeeded(beatsForLines(battle.lines, battle.narration, view))];
            pushBeats('bk-entry is-battle', combined, { suffix: [renderTropeCardSlot(battle.tropeGuard, { showCard: showTropeCard })] });
            if (state.phase === 'narrating') addWorking('Game Master working');
            baseKey = `battle:${battle.encounterId}:${battle.round}:${battle.report?.round || 0}:${pageLimit}`;
            contentKey = `${baseKey}:${state.phase}:sealed:${pages.length}`;
        } else if (isOpeningWaiting) {
            addWorking('Setting the scene');
            baseKey = `opening:${pageLimit}`;
            contentKey = 'opening:pending';
        } else if (pendingRuling && !turns.some(turn => turn.n === pendingRuling.n)) {
            const ruling = tray(pendingRuling, names, { kittyless });
            if (ruling && rolledShown !== pendingRuling.n) ruling.dataset.bkFresh = 'true';
            setRolledShown(pendingRuling.n);
            pages.push(pendingPage(view, pendingRuling, ruling, kittyless, allBeats));
            if (state.phase === 'narrating') addWorking('Writing');
            baseKey = `turn:${pendingRuling.n}:${pageLimit}`;
            contentKey = `${baseKey}:${state.phase}:pending`;
        } else {
            clearPending?.();
            const isEnding = state.status === 'ending' || state.phase === 'ending';
            const newest = latestTurn(view);
            if (newest) {
                const beats = paginateIfNeeded(beatsForTurn(newest, view));
                const suffix = [shortNote(newest.shortfall), pageCitations(newest.webSources), renderTropeCardSlot(newest.tropeGuard, { showCard: showTropeCard })];
                const ds = { turn: String(newest.n) };
                if (!beats.length) {
                    pages.push({ kind: 'beat', label: `Turn ${newest.n}`, node: h('div', { class: 'bk-page-inner bk-entry', dataset: ds, 'data-i18n-ignore': 'true' }, [tray(newest, names, { kittyless }), ...suffix].filter(Boolean)) });
                } else {
                    pushBeats('bk-entry', beats, { prefix: tray(newest, names, { kittyless }), suffix, dataset: ds });
                }
                baseKey = `turn:${newest.n}:${pageLimit}`;
                contentKey = `${baseKey}:${state.phase}:sealed:${beats.length}`;
            } else {
                const unanswered = view.frozen?.worldMode === 'custom' && state.opening?.source === 'template' && view.storyteller?.notice?.step === 'opening';
                const openingBeats = unanswered ? [] : paginateIfNeeded(beatsForOpening(view));
                if (unanswered) pages.push({ kind: 'beat', label: 'Opening', node: h('div', { class: 'bk-page-inner bk-opening bk-unanswered' }, [h('p', {}, [h('b', { text: view.world?.title || view.title || '' })]), h('p', { text: view.world?.pitch || '' }), h('p', { class: 'bk-quiet', text: 'The storyteller did not answer.' })]) });
                pushBeats('bk-opening', openingBeats, { suffix: [shortNote(state.opening?.shortfall), pageCitations(state.opening?.webSources), renderTropeCardSlot(state.opening?.tropeGuard, { showCard: showTropeCard })] });
                baseKey = `opening:${pageLimit}`;
                contentKey = `${baseKey}:${state.opening?.source || ''}:${state.phase}:sealed:${openingBeats.length}`;
            }
            if (state.phase === 'narrating' || state.phase === 'rerolling' || isEnding) {
                addWorking(state.phase === 'rerolling' ? 'Dealing choices' : (isEnding ? 'Writing epilogue' : 'Writing'));
            }
        }

        choicesPageIndex = -1;
        if (hasChoices) {
            choicesPageIndex = pages.length;
            if (choicesBox.parentNode !== choicesPage) choicesPage.append(choicesBox);
            pages.push({
                kind: 'choices',
                label: battle ? 'Your move' : 'Choices',
                className: 'bk-page--choices',
                node: choicesPage,
            });
        }

        const urls = collectPortraitUrls(allBeats, view);
        warmPortraitUrls(urls);
        const prevIndex = pager.index();
        const sameContent = contentKey === lastContentKey;
        // A late piece of the table draws the same story again: a page that comes out alike stays as it is, and one that
        // does not keeps the reader's place.
        const place = sameContent ? pager.track.childNodes[prevIndex]?.scrollTop : 0;
        const next = pages.map(({ kind, node }) => ({ node, html: kind === 'beat' && !liveBuilt && node.outerHTML }));
        const kept = [choicesPage];
        if (sameContent) {
            next.forEach((page, i) => {
                if (!page.html || page.html !== drawn[i]?.html) return;
                page.node = pages[i].node = drawn[i].node;
                kept.push(page.node);
            });
        }
        drawn = next;
        keepLoadedImages([...pager.track.childNodes].filter(slide => !kept.includes(slide.firstChild)), pages.map(page => page.node).filter(node => !kept.includes(node)));
        setDockWorking(dockWorking ? workingNode : null, dockWorking);

        const sameBase = Boolean(baseKey) && baseKey === lastBaseKey;
        // Turning the device pages the same turn afresh.
        const turnOf = key => key.replace(/:\d+$/, '');
        const sameTurn = baseKey && turnOf(baseKey) === turnOf(lastBaseKey);
        if (!sameTurn) {
            returnToChoices = false;
        } else if (state.phase === 'rerolling' && wasOnChoices) {
            returnToChoices = true;
        }
        let jumpTo = 0;
        if (sameContent) {
            jumpTo = Math.min(prevIndex, Math.max(0, pages.length - 1));
        } else if (sameTurn && hasChoices && (returnToChoices || wasOnChoices)) {
            jumpTo = choicesPageIndex;
            returnToChoices = false;
        } else if (sameBase) {
            jumpTo = Math.min(prevIndex, Math.max(0, pages.length - 1));
        }
        lastContentKey = contentKey;
        lastBaseKey = baseKey;
        logBtn.hidden = !turns.length && !beatsForOpening(view).length;

        pager.setPages(pages, { jumpTo, instant: true, silent: true });
        if (place) pager.track.childNodes[jumpTo].scrollTop = place;
        syncJumpButton(pager.index());
        const current = pager.current();
        if (!sameContent && current?.kind === 'choices') {
            const slide = choicesBox?.closest('.bk-page--choices');
            if (slide) slide.scrollTop = 0;
        }
        onBeatChange?.(current?.beat ?? null, current?.kind ?? 'beat');
    }

    function setLayout({ layout, device } = {}) {
        const nextLayout = layout || activeLayout;
        const nextDevice = device || activeDevice;
        const prevLimit = currentPaginationLimit();
        activeLayout = nextLayout;
        activeDevice = nextDevice;
        const nextLimit = currentPaginationLimit();
        if (lastRenderArgs && prevLimit !== nextLimit) {
            render(lastRenderArgs);
        }
    }

    return {
        element: pager.element,
        pager,
        render,
        setLayout,
        isOnChoicesPage,
        goToChoices,
        next: () => pager.next(),
        prev: () => pager.prev(),
        destroy() {
            warmImages.clear();
            pager.destroy();
        },
    };
}
