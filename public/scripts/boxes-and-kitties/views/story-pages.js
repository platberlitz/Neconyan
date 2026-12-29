import { keepLoadedImages } from '../../loaded-images.js';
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
        if (slot.isConnected) dispatchEvent(new Event('resize'));
    }).catch(() => {});
    return slot;
}
const renderTropeCardSlot = (report, { showCard = true } = {}) => (report && showCard !== false ? lazySlot('tg', () => import('../components/trope-guard-card.js'), m => m.renderTropeGuardCard(report, { showCard })) : null);
const shortNote = s => s && h('p', { class: 'bk-quiet bk-shortfall', text: `Shorter than asked: ${s.words} of ${s.targetWords} words, ${s.exchanges} of ${s.minExchanges} exchanges.` });
const pageCitations = sources => (Array.isArray(sources) && sources.length ? lazySlot('cite', () => import('./story-scroll.js'), m => m.webCitations(sources)) : null);
import { beatsForLines, beatsForOpening, beatsForTurn, collectPortraitUrls, hasPersonaSpriteArt, personaNameOf, personaSpriteOf } from '../shared/beats.js';

// Only a phone needs it; until it is here, or without it, a long page scrolls.
let pageFit = null;

export function shortLandscapeMedia() {
    return matchMedia('(max-height: 540px) and (orientation: landscape) and (pointer: coarse)');
}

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
export function createStoryPages({ choicesBox, kittyless = false, onBeatChange, onFaces, onOpenLog } = {}) {
    let lastContentKey = '';
    let lastBaseKey = '';
    let lastTalkKey = '';
    let drawn = [];
    let returnToChoices = false;
    let choicesPageIndex = -1;
    let lastRenderArgs = null;
    let reading = null;
    let wordsSeen = false;
    let rulingOpen = false;
    let drawnFor = '';
    let measured = 0;
    let correctedTrack = null;
    const correctedPages = new Set();
    const correctedAssets = new Set();
    let recovering = false;
    let retried = '';
    let fittedNotice = '';
    let restoreControls;
    let heldFit = false;
    let passages = [];
    let resizing = null;
    let measuredAhead = false;
    let finishing = null;
    let slowest = 0;
    let deferredTalk = null;
    let choiceAnchor;
    let facesEnd = '';
    let tightFor = '';
    let turned = null;
    let statusPage = -1;
    let toldRefusal = null;
    const WRITING = '.bk-act-speak-pill, .bk-free-action-pill, .bk-say-pill, .bk-say-edit, .bk-say-clear';

    function rememberChoice() {
        const current = pager.current();
        if (choiceAnchor || !drawnFor || current?.kind !== 'choices') return;
        const focused = document.activeElement;
        const button = (focused && current.node.contains(focused) && focused)
            || current.node.querySelector('.bk-act-speak-pill:not([hidden])')
            || current.node.querySelector('button:not([hidden], [disabled])');
        if (button) choiceAnchor = button;
    }

    const lengthOf = nodes => nodes.reduce((sum, node) => sum + node.textContent.replace(/\s+/g, '').length, 0);

    /** The page with this control, or with the one drawn in its place. */
    function pageOfControl(pages, control) {
        const find = test => pages.findIndex(page => page.kind === 'choices' && test(page.node));
        const held = find(node => node.contains(control));
        if (held >= 0) return held;
        const { choiceId } = control.dataset;
        const alike = control.matches(WRITING) ? node => node.matches(WRITING)
            : node => (choiceId ? node.dataset.choiceId === choiceId : node.textContent === control.textContent);
        return find(node => [...node.querySelectorAll('button:not([hidden])')].some(alike));
    }

    function restoreChoices() {
        rememberChoice();
        restoreControls?.();
        restoreControls = null;
    }

    /** The page last read in each story: [turn, place, choice group], kept in this browser. */
    function lastRead(place) {
        const id = lastRenderArgs?.view?.id;
        try {
            const all = JSON.parse(localStorage.getItem('bk-page-read')) ?? {};
            if (!place) return all[id];
            delete all[id];
            localStorage.setItem('bk-page-read', JSON.stringify(Object.fromEntries([...Object.entries(all), [id, place]].slice(-40))));
        } catch { /* Without storage a story opens on the first page of its turn. */ }
    }

    // Phones, upright or sideways: a page never scrolls, a longer one goes on over further pages.
    // A notice can arrive without changing the pages' own room.
    const watch = new ResizeObserver(() => refit());
    const watched = new WeakSet();
    const shortLandscape = shortLandscapeMedia();
    const root = document.getElementById('bk-root');
    const boxOf = () => (pager.track.clientWidth && (root?.dataset.bkDevice === 'phone' || shortLandscape.matches)
        ? `${root?.clientWidth}:${root?.clientHeight}:${innerWidth}:${innerHeight}:${root?.dataset.bkLayout}:${getComputedStyle(document.documentElement).fontSize}:${getComputedStyle(pager.element).getPropertyValue('--bk-narration-size')}` : '');
    const textSize = box => box.split(':').slice(-2).join();
    function editingChoices() {
        const field = document.activeElement;
        return isOnChoicesPage() && field?.matches('textarea, input[type="text"], [contenteditable="true"]')
            && (pager.track.contains(field) || root?.contains(field.closest('.bk-action-sheet')));
    }

    /** Story words on the open page stay with the reader when the app lays the pages out again. */
    function noteWords() {
        if (pager.current()?.node?.querySelector('.bk-bubble-text')?.textContent.trim()) wordsSeen = true;
    }

    function refit(grown, live = false) {
        const slide = pager.track.children[pager.index()];
        if (!lastRenderArgs || !slide) return;
        const box = boxOf();
        if ((box || drawnFor) && editingChoices()) {
            heldFit = true;
            return;
        }
        if (box === drawnFor) {
            if (!drawnFor) return;
            if (live) {
                const tail = pager.track.querySelector('.bk-live-caret')?.closest('.bk-page');
                const overflow = tail && (pageFit.atRest(tail, () => tail.scrollHeight) > measured + 1 || (tail === slide && pageFit.tooTall(slide)));
                // The short stage ends as soon as the words fit again: look once for each new text or card height.
                const now = recovering && `${pager.dock.offsetHeight}:${pager.track.textContent.length}`;
                const again = now && now !== retried;
                if (again) retried = now;
                if (overflow || again) render(lastRenderArgs);
                else noteWords();
                return;
            }
            if (!grown) {
                // A fit can itself resize the track. Correct it once for this view, viewport and height of the
                // waiting card and notice, without feeding each new content height back into another fit.
                const dock = `${pager.dock.offsetHeight || 0}:${lastRenderArgs.notice?.offsetHeight || 0}`;
                // A page turned to later may be cut although the first one fitted: correct each such page once.
                const cut = pageFit.tooTall(slide);
                const page = `${dock}:${pager.index()}`;
                const lost = cut && !slide.classList.contains('bk-page--full-content') && !correctedPages.has(page);
                if (!lost && (correctedTrack === dock || (!recovering && !cut))) return;
                correctedTrack = dock;
                correctedPages.add(page);
            }
        } else {
            if (resizing) return;
            if (!measuredAhead && pageFit && box && drawnFor && textSize(box) !== textSize(drawnFor)) {
                resizing = requestAnimationFrame(() => { resizing = setTimeout(measureAhead, 0, passages); });
                return;
            }
            correctedTrack = null;
            correctedPages.clear();
            correctedAssets.clear();
        }
        // On a short sideways screen the live track already excludes both control rows.
        // A temporary measuring page can change the layout; do not borrow that extra room.
        const limit = shortLandscape.matches && slide.dataset.bkPageKind !== 'choices' && !slide.classList.contains('bk-page--full-content')
            ? pageFit.laneHeight(pager.track) || undefined : undefined;
        render(lastRenderArgs, limit);
    }

    /** The one button stands at the left, or at the right where only that is clear. Tells whether anything changed. */
    function toButton(notice, covers) {
        const { dataset } = notice;
        const first = dataset.bkTight === '' || dataset.bkTight === 'scene';
        if (first) delete dataset.bkSide;
        else if (dataset.bkSide) return false;
        dataset.bkTight = 'button';
        if (!covers(notice)) return first;
        dataset.bkSide = 'end';
        if (!covers(notice)) return true;
        delete dataset.bkSide;
        return first;
    }

    /** A notice over a face takes less room, and the pages follow when the room below the faces changes. */
    function clearFaces(covers) {
        const notice = lastRenderArgs?.notice;
        if (!drawnFor || editingChoices()) return false;
        const style = pager.element.closest('.bk-left')?.style;
        const end = ['--bk-face-end', '--bk-plate-end', '--bk-names-end'].map(name => style?.getPropertyValue(name) || '').join('|');
        const tight = Boolean(notice?.textContent) && 'bkTight' in notice.dataset;
        const over = Boolean(notice?.textContent) && !notice.querySelector('[data-bk-open]') && covers(notice);
        const shrinks = over && !tight;
        // In the story column a tight notice covers no face; at a new size it takes its ordinary place again before anything else gives way.
        if (tight && !over && tightFor && tightFor !== boxOf() && !notice.querySelector('[data-bk-open]')) {
            delete notice.dataset.bkTight;
            delete notice.dataset.bkSide;
            tightFor = '';
            facesEnd = end;
            render(lastRenderArgs);
            return false;
        }
        // A notice on the scene that still lies on a face beside a sideways page shrinks to one button for the rest of the turn.
        if (shrinks) {
            notice.dataset.bkTight = '';
            tightFor = boxOf();
        } else if (!(over && shortLandscape.matches && toButton(notice, covers)) && (end === facesEnd || !(tight || recovering))) {
            if (tight) tightFor = boxOf();
            return false;
        }
        facesEnd = end;
        render(lastRenderArgs);
        return shrinks;
    }

    /** After a new text size the passages are measured one at a time, so the page answers in between; then they are laid out. */
    function measureAhead([passage, ...rest]) {
        if (listening.signal.aborted) return;
        if (passage && !editingChoices()) {
            pageFit.fitPages([{ ...passage, node: passage.node.cloneNode(true), beat: passage.beat && { ...passage.beat } }], pager);
            resizing = setTimeout(measureAhead, 0, rest);
            return;
        }
        resizing = null;
        measuredAhead = true;
        refit();
        measuredAhead = false;
    }

    /** On a slow phone the finished turn is measured the same way; what was being read stays until all of it is ready. */
    function finishAhead([passage, ...rest]) {
        if (listening.signal.aborted) return;
        if (passage && boxOf() === drawnFor) {
            pageFit.fitPages([passage], pager);
            finishing = setTimeout(finishAhead, 0, rest);
            return;
        }
        finishing = null;
        measuredAhead = true;
        render(lastRenderArgs);
        measuredAhead = false;
    }

    function refitLoaded(asset) {
        if (!drawnFor || correctedAssets.has(asset)) return;
        correctedAssets.add(asset);
        if (asset === 'fonts') pageFit?.forgetMeasured(pager);
        refit(true);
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
        onclick: () => choicesPageIndex >= 0 && pager.go(choicesPageIndex),
    });

    const choicesPage = h('div', { class: 'bk-page-inner bk-page-choices' });
    let lastPage = 0;
    const pager = createPager({
        label: 'Story pages',
        className: 'bk-story-pager',
        extraControls: [logBtn, toChoicesBtn],
        onChange: (index, item) => {
            syncJumpButton(index);
            if (item?.kind === 'choices') topOfChoices();
            onBeatChange?.(item?.beat ?? null, item?.kind ?? 'beat', index - lastPage);
            lastPage = index;
            reading = item?.at || null;
            wordsSeen = false;
            noteWords();
            lastRead([lastBaseKey, reading, item?.kind === 'choices' ? index - choicesPageIndex : 0, item?.kind === 'talk']);
            // Laying out a page just turned to must not carry the reader past anything it began with.
            turned = { from: item?.kind === 'choices' ? lengthOf([...pager.track.children].slice(choicesPageIndex, index)) : -1 };
            try {
                refit();
            } finally {
                turned = null;
            }
        },
    });

    function syncJumpButton(index = pager.index()) {
        const arrived = index >= choicesPageIndex;
        toChoicesBtn.hidden = false;
        // In a second row its room stays on the choices pages, or Previous and Next would drop by a row.
        const held = arrived && choicesPageIndex > 0 && Boolean(boxOf())
            && toChoicesBtn.getBoundingClientRect().top >= pager.element.querySelector('.bk-pager-prev').getBoundingClientRect().bottom - 1;
        toChoicesBtn.hidden = arrived && !held;
        toChoicesBtn.style.visibility = held ? 'hidden' : '';
    }

    function topOfChoices() {
        const slide = choicesBox?.closest('.bk-page--choices');
        if (slide) slide.scrollTop = 0;
    }

    const isRulingOpen = () => Boolean(pager.track.querySelector('.bk-roll-strip')?.open);

    function isOnChoicesPage() {
        return pager.current()?.kind === 'choices';
    }

    function render(args, limit, squeezed = null) {
        if (finishing) {
            if (args.hasChoices && boxOf() === drawnFor) return void (lastRenderArgs = args);
            clearTimeout(finishing);
            finishing = null;
        }
        const focus = squeezed ? squeezed.focus : pager.track.contains(document.activeElement) ? document.activeElement : null;
        const currentRuling = pager.current()?.node?.querySelector('.bk-ruling');
        restoreChoices();
        if (args !== lastRenderArgs) {
            correctedTrack = null;
            correctedPages.clear();
            correctedAssets.clear();
        }
        lastRenderArgs = args;
        const { view, names, pendingRuling, rolledShown, setRolledShown, clearPending, isOpeningWaiting, hasChoices, battleView = null, workingNode = null, liveStory = null, phoneTalk = null, notice = null, placeNotice = null } = args;
        const state = view.state;
        const turns = Array.isArray(state.turns) ? state.turns : [];
        const battle = state?.mode === 'battle' && state.battle ? state.battle : null;
        const pending = pendingRuling && !turns.some(turn => turn.n === pendingRuling.n) ? pendingRuling : null;
        let pages = [];
        const allBeats = [];
        let wasOnChoices = isOnChoicesPage();
        const drawnChoiceIndex = choicesPageIndex;
        const place = pager.track.children[pager.index()]?.scrollTop;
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
                const contextBeat = aside ? main : null;
                const body = aside ? renderAside(beat, main, { kittyless }) : [renderBubble(beat, { kittyless })];
                if (!aside) main = beat;
                const parts = [i === 0 && prefix, ...body, ...(i === list.length - 1 ? suffix : [])].filter(Boolean);
                pages.push({ kind: 'beat', label: beat.tag === 'narrate' ? 'Narration' : beat.speakerName, beat, contextBeat, kittyless, node: h('div', props, parts) });
            });
        }
        function addPending() {
            const ruling = tray(pending, names, { kittyless });
            if (ruling && rolledShown !== pending.n) ruling.dataset.bkFresh = 'true';
            setRolledShown(pending.n);
            if (ruling || pending.spoken || state.phase !== 'paused-error') pages.push(pendingPage(view, pending, ruling, kittyless, allBeats));
        }

        const liveBuilt = liveStory?.buildPages?.({
            view, state, battle, battleView, isOpeningWaiting, pendingRuling,
            shortReport, tray, names, rolledShown, setRolledShown, allBeats,
        }) || null;

        if (liveBuilt) {
            pages.push(...liveBuilt.pages);
            baseKey = liveBuilt.baseKey;
            contentKey = liveBuilt.contentKey;
            dockWorking = Boolean(liveBuilt.dockWorking && workingNode);
        } else if (battle) {
            const combined = [...(battleView?.reportBeats?.(view, { short: shortReport }) || []), ...beatsForLines(battle.lines, battle.narration, view)];
            pushBeats('bk-entry is-battle', combined, { suffix: [renderTropeCardSlot(battle.tropeGuard, { showCard: showTropeCard })] });
            if (state.phase === 'narrating') addWorking('Game Master working');
            baseKey = `battle:${battle.encounterId}:${battle.round}:${battle.report?.round || 0}`;
            contentKey = `${baseKey}:${state.phase}:sealed:${pages.length}`;
        } else if (isOpeningWaiting) {
            addWorking('Setting the scene');
            baseKey = 'opening';
            contentKey = 'opening:pending';
        } else if (pending && state.phase !== 'paused-error') {
            addPending();
            if (state.phase === 'narrating') addWorking('Writing');
            baseKey = `turn:${pending.n}`;
            contentKey = `${baseKey}:${state.phase}:pending`;
        } else {
            if (!pending) clearPending?.();
            const isEnding = state.status === 'ending' || state.phase === 'ending';
            const latest = latestTurn(view);
            const laterChapter = state.kamige && state.act > 1;
            const newest = laterChapter && latest?.act !== state.act ? null : latest;
            const chapterOpening = laterChapter && (state.kamige.chapterOpening || !newest);
            if (chapterOpening) {
                const title = `Chapter ${state.act}`;
                pages.push({
                    kind: 'chapter',
                    label: title,
                    node: h('header', { class: 'bk-page-inner bk-act-banner' }, [
                        h('h2', { class: 'bk-heading bk-act-title', text: title }),
                        h('p', { class: 'bk-quiet', text: state.kamige.scene?.title || state.scene?.title || '' }),
                    ]),
                });
            }
            if (newest) {
                const beats = beatsForTurn(newest, view);
                const suffix = [shortNote(newest.shortfall), pageCitations(newest.webSources), renderTropeCardSlot(newest.tropeGuard, { showCard: showTropeCard })];
                const ds = { turn: String(newest.n) };
                if (!beats.length) {
                    pages.push({ kind: 'beat', label: `Turn ${newest.n}`, node: h('div', { class: 'bk-page-inner bk-entry', dataset: ds, 'data-i18n-ignore': 'true' }, [tray(newest, names, { kittyless }), ...suffix].filter(Boolean)) });
                } else {
                    pushBeats('bk-entry', beats, { prefix: tray(newest, names, { kittyless }), suffix, dataset: ds });
                }
                baseKey = `turn:${newest.n}`;
                contentKey = `${baseKey}:${state.phase}:sealed:${beats.length}`;
            } else if (laterChapter) {
                baseKey = `chapter:${state.act}`;
                contentKey = `${baseKey}:${state.phase}`;
            } else {
                const unanswered = view.frozen?.worldMode === 'custom' && state.opening?.source === 'template' && view.storyteller?.notice?.step === 'opening';
                const openingBeats = unanswered ? [] : beatsForOpening(view);
                if (unanswered) pages.push({ kind: 'beat', label: 'Opening', node: h('div', { class: 'bk-page-inner bk-opening bk-unanswered' }, [h('p', {}, [h('b', { text: view.world?.title || view.title || '' })]), h('p', { text: view.world?.pitch || '' }), h('p', { class: 'bk-quiet', text: 'The storyteller did not answer.' })]) });
                pushBeats('bk-opening', openingBeats, { suffix: [shortNote(state.opening?.shortfall), pageCitations(state.opening?.webSources), renderTropeCardSlot(state.opening?.tropeGuard, { showCard: showTropeCard })] });
                baseKey = 'opening';
                contentKey = `${baseKey}:${state.opening?.source || ''}:${state.phase}:sealed:${openingBeats.length}`;
            }
            if (chapterOpening) contentKey += `:chapter:${state.act}`;
            // A failed telling keeps the last readable pages ahead of the interrupted turn.
            if (pending) {
                addPending();
                contentKey += `:paused:${pending.n}:${pages.length}`;
            }
            if (state.phase === 'narrating' || state.phase === 'rerolling' || isEnding) {
                addWorking(state.phase === 'rerolling' ? 'Dealing choices' : (isEnding ? 'Writing epilogue' : 'Writing'));
            }
        }

        if (dockWorking) {
            workingNode.classList.add('bk-working-compact');
            workingNode.dataset.bkCompact = 'true';
        }
        pager.setDock(dockWorking ? workingNode : null);
        const talkStart = pages.length;
        if (phoneTalk) {
            pages.push(...phoneTalk.transcript.map(page => ({ ...page, node: page.node.cloneNode(true) })));
            contentKey += `:talk:${phoneTalk.key}`;
        }
        pages.forEach((page, i) => { page.at = [i, 0]; });
        const fitBox = boxOf();
        if (dockWorking && !squeezed && (fitBox !== drawnFor || baseKey !== lastBaseKey)) delete workingNode.dataset.bkTight;
        placeNotice?.();
        if (notice && !watched.has(notice)) {
            watched.add(notice);
            watch.observe(notice);
        }
        const noticeText = notice?.textContent || '';
        if (notice && !squeezed && (fitBox !== drawnFor || baseKey !== lastBaseKey || noticeText !== fittedNotice)) delete notice.dataset.bkTight;
        fittedNotice = noticeText;
        drawnFor = fitBox;
        const stored = lastBaseKey ? null : lastRead();
        const talkReading = phoneTalk?.transcript.length && (deferredTalk?.[0] === baseKey ? deferredTalk[1]
            : stored?.[0] === baseKey && stored[3] ? stored[1]
                : lastTalkKey === phoneTalk.key && baseKey === lastBaseKey ? reading : null);
        const canGive = box => Boolean(box) && !('bkTight' in box.dataset);
        const canRow = () => Boolean(dockWorking) && workingNode.dataset.bkTight === '';
        const draft = canGive(dockWorking && workingNode) || canGive(noticeText && notice) || canRow();
        passages = pages.map(page => ({ ...page, node: page.node.cloneNode(true) }));
        if (drawnFor && pageFit && hasChoices && choicesPageIndex < 0 && slowest > 120 && passages.length > 1 && !measuredAhead) {
            finishing = setTimeout(finishAhead, 0, passages);
            return;
        }
        const began = performance.now();
        if (drawnFor && pageFit) {
            ({ pages, measured } = pageFit.fitPages(pages, pager, { reading: talkReading, limit, draft }));
            slowest = hasChoices ? 0 : Math.max(slowest, performance.now() - began);
        } else if (drawnFor) {
            drawnFor = '';
            import('../components/page-fit.js').then((m) => {
                pageFit = m;
                if (boxOf()) render(lastRenderArgs);
            }).catch(() => {});
        }
        const cramped = () => Boolean(drawnFor && pages.some(page => page.className?.includes('bk-page--full-content')));
        // Without room for a line or a choice, the waiting card and then a notice give way before the pages do.
        const giveWay = box => {
            if (!canGive(box)) return false;
            box.dataset.bkTight = '';
            tightFor = boxOf();
            return true;
        };
        // The card gives way twice: last of all it shrinks to a single row.
        const giveRow = () => {
            if (!canRow()) return false;
            workingNode.dataset.bkTight = 'row';
            return true;
        };
        // Last of all on a sideways screen the notice lies on the scene, where it may still give way to one button.
        const lieOnScene = () => {
            if (!noticeText || !shortLandscape.matches || notice.dataset.bkTight !== '') return false;
            // Only a cramped open page sends the notice to the scene.
            const open = pages[Math.min(pager.index(), pages.length - 1)];
            if (!open?.className?.includes('bk-page--full-content')) return false;
            notice.dataset.bkTight = 'scene';
            tightFor = boxOf();
            return true;
        };
        recovering = cramped();
        if (recovering && (giveWay(dockWorking && workingNode) || giveWay(noticeText && notice) || giveRow() || lieOnScene())) {
            return render(args, limit && pager.track.clientHeight, { focus });
        }
        // A combined ruling and first line may become two pages as the reply grows or seals.
        const rulingIndex = fitBox ? pages.findIndex(page => page.node.querySelector('.bk-ruling')) : -1;
        if (rulingIndex >= 0) pages[rulingIndex].at[1] = -1;
        choicesPageIndex = -1;
        if (hasChoices) {
            choicesPageIndex = pages.length;
            if (choicesBox.parentNode !== choicesPage) choicesPage.append(choicesBox);
            const choices = [{ kind: 'choices', label: battle ? 'Your move' : 'Choices', className: 'bk-page--choices', node: choicesPage }, ...(phoneTalk?.controls || [])];
            if (drawnFor && pageFit) {
                const fitted = pageFit.fitControls(choices, pager);
                restoreControls = fitted.restore;
                pages.push(...fitted.pages);
                recovering = cramped();
                if (recovering && (giveWay(noticeText && notice) || lieOnScene())) {
                    choicesPageIndex = drawnChoiceIndex;
                    return render(args, limit && pager.track.clientHeight, { focus });
                }
            } else pages.push(...choices);
        }

        onFaces?.(collectPortraitUrls(allBeats, view));
        const prevIndex = pager.index();
        const sameContent = contentKey === lastContentKey;
        // How this ruling was laid out: a page kept below may already have been opened or closed by hand.
        rulingOpen = Boolean(pages[rulingIndex]?.node.querySelector('.bk-roll-strip')?.open);
        // A late piece redraws the same story: a page that comes out alike stays.
        const next = pages.map(({ kind, node }) => ({ node, html: (kind === 'talk' || (kind === 'beat' && !liveBuilt)) && node.outerHTML }));
        const kept = [choicesPage, ...(phoneTalk?.controls || []).map(page => page.node)];
        if (sameContent) {
            next.forEach((page, i) => {
                if (!page.html || page.html !== drawn[i]?.html) return;
                page.node = pages[i].node = drawn[i].node;
                kept.push(page.node);
            });
        }
        drawn = next;
        keepLoadedImages([...pager.track.childNodes].filter(slide => !kept.includes(slide.firstChild)), pages.map(page => page.node).filter(node => !kept.includes(node)));

        const resumed = Boolean(baseKey) && stored?.[0] === baseKey;
        if (resumed) {
            reading = stored[1];
            wasOnChoices = !reading;
            if (stored[3] && !phoneTalk) deferredTalk = stored;
        }
        const restoredTalk = deferredTalk?.[0] === baseKey && Boolean(phoneTalk?.transcript.length);
        if (restoredTalk) {
            reading = deferredTalk[1];
            wasOnChoices = false;
        }
        if (restoredTalk || (deferredTalk && deferredTalk[0] !== baseKey)) deferredTalk = null;
        const sameTurn = resumed || (Boolean(baseKey) && baseKey === lastBaseKey);
        if (!sameTurn) {
            returnToChoices = false;
        } else if (state.phase === 'rerolling' && wasOnChoices) {
            returnToChoices = true;
        }
        // The place is kept in the words: another screen or text size pages them afresh.
        const placeOf = ([i, from]) => Math.max(0, pages.findLastIndex(({ at }) => at && (at[0] < i || (at[0] === i && at[1] <= from))));
        let jumpTo = !sameTurn ? 0 : reading ? placeOf(reading) : prevIndex;
        if (!sameTurn) wordsSeen = false;
        if (sameTurn && currentRuling && rulingIndex >= 0 && !turned) {
            // Words already read beside the ruling are followed; a ruling still waiting for them stays.
            reading = [pages[rulingIndex].at[0], wordsSeen ? 0 : -1];
            jumpTo = placeOf(reading);
        }
        if (sameTurn && choicesPageIndex >= 0 && (returnToChoices || wasOnChoices)) {
            const oldGroup = resumed ? Math.max(0, Number(stored[2]) || 0) : Math.max(0, prevIndex - drawnChoiceIndex);
            jumpTo = resumed || (drawnChoiceIndex >= 0 && phoneTalk?.key === lastTalkKey)
                ? Math.min(choicesPageIndex + oldGroup, pages.length - 1) : choicesPageIndex;
            returnToChoices = false;
        }
        const newExchange = sameTurn && !resumed && !restoredTalk && phoneTalk?.transcript.length && phoneTalk.key !== lastTalkKey
            && (wasOnChoices || pager.current()?.kind === 'talk');
        if (newExchange) {
            // Held sideways one page holds little: until the answer comes, it is the one that says who is thinking.
            const thinking = shortLandscape.matches ? pages.findIndex(page => page.node.querySelector('.bk-talk-wait')) : -1;
            jumpTo = thinking >= 0 ? thinking : placeOf([talkStart, 0]);
            reading = pages[jumpTo].at;
        }
        // Regrouping can move the same controls to a different page number.
        const anchor = (phoneTalk?.key || '') === lastTalkKey ? choiceAnchor || focus : focus;
        const anchoredPage = anchor ? pageOfControl(pages, anchor) : -1;
        choiceAnchor = null;
        if (sameTurn && wasOnChoices && !newExchange && anchoredPage >= 0) jumpTo = anchoredPage;
        // A move just sent shows that it is being judged, and gives the writing controls back if it is refused.
        const drawnStatus = statusPage;
        const holding = selector => pages.findIndex(page => page.kind === 'choices' && page.node.querySelector(selector));
        statusPage = holding('.bk-free-action-status:not(.bk-press-refused)');
        if (sameTurn && wasOnChoices && !turned && (statusPage >= 0 ? drawnStatus < 0 || prevIndex === drawnStatus : prevIndex === drawnStatus)) {
            const shown = statusPage >= 0 ? statusPage : holding(WRITING);
            if (shown >= 0) jumpTo = shown;
        }
        // A refusal is read at once, wherever the press left the reader.
        const refused = holding('.bk-press-refused');
        const refusal = refused >= 0 ? pager.element.closest('.bk-table-view')?.dataset.bkRefused : null;
        if (refusal && refusal !== toldRefusal && !turned) jumpTo = refused;
        toldRefusal = refusal;
        if (sameTurn && turned?.from >= 0 && choicesPageIndex >= 0) {
            jumpTo = choicesPageIndex;
            while (jumpTo + 1 < pages.length && lengthOf(pages.slice(choicesPageIndex, jumpTo + 1).map(page => page.node)) <= turned.from) jumpTo += 1;
        }
        lastContentKey = contentKey;
        lastBaseKey = baseKey;
        lastTalkKey = phoneTalk?.key || '';
        logBtn.hidden = !turns.length && !beatsForOpening(view).length;

        pager.setPages(pages, { jumpTo, instant: true, silent: true });
        if (focus?.isConnected && !focus.closest('[inert]')) focus.focus({ preventScroll: true });
        // Redraws keep the scroll place.
        if (sameContent && place) pager.track.children[pager.index()].scrollTop = place;
        syncJumpButton();
        const current = pager.current();
        noteWords();
        if (!sameTurn || !reading || pager.index() === rulingIndex) reading = current?.at || null;
        if (newExchange && current?.at) lastRead([baseKey, current.at, 0, current.kind === 'talk']);
        if (!sameContent && current?.kind === 'choices') topOfChoices();
        onBeatChange?.(current?.beat ?? null, current?.kind ?? 'beat');
    }

    watch.observe(pager.track);
    const listening = new AbortController();
    globalThis.addEventListener('resize', () => refit(), listening);
    document.fonts?.addEventListener('loadingdone', () => refitLoaded('fonts'), listening);
    pager.track.addEventListener('load', event => {
        const image = event.target;
        const source = image.currentSrc || image.src;
        // Refitting can recreate the element and fire load again for the same picture.
        if (source && image.matches('img') && image.closest('.bk-page[data-bk-page-index]')) refitLoaded(`image:${source}`);
    }, { capture: true, signal: listening.signal });
    // An opened ruling needs more room, so the pages are laid out again. The strip notes its own state first.
    pager.track.addEventListener('toggle', event => {
        if (!event.target.matches('.bk-roll-strip')) return;
        requestAnimationFrame(() => {
            if (listening.signal.aborted || !drawnFor || isRulingOpen() === rulingOpen) return;
            const focused = document.activeElement?.matches('.bk-roll-sum');
            wordsSeen = false;
            render(lastRenderArgs);
            if (focused) pager.track.querySelector('.bk-roll-sum')?.focus({ preventScroll: true });
        });
    }, { capture: true, signal: listening.signal });
    root?.addEventListener('focusout', () => {
        if (!heldFit) return;
        requestAnimationFrame(() => {
            if (!heldFit || listening.signal.aborted || editingChoices()) return;
            heldFit = false;
            refit(true);
        });
    }, listening);
    const fontWatch = typeof MutationObserver === 'function' ? new MutationObserver(() => refit()) : null;
    fontWatch?.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
    if (root) fontWatch?.observe(root, { attributes: true, attributeFilter: ['style', 'data-bk-layout', 'data-bk-device'] });

    return {
        element: pager.element,
        pager,
        render,
        refit,
        clearFaces,
        restoreChoices,
        isOnChoicesPage,
        next: () => pager.next(),
        prev: () => pager.prev(),
        destroy() {
            watch.disconnect();
            fontWatch?.disconnect();
            clearTimeout(finishing);
            listening.abort();
            restoreChoices();
            pager.destroy();
        },
    };
}
