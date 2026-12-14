import { keepLoadedImages, setImageSource } from '../../loaded-images.js';
import { button, h } from '../ui.js';
import { createPager } from '../components/pager.js';
import { renderBubble } from '../components/bubble.js';
import { tray } from '../components/tray.js';

let tropeCardModule = null;
function renderTropeCardSlot(report, { showCard = true } = {}) {
    if (!report || showCard === false) return null;
    if (tropeCardModule) return tropeCardModule.renderTropeGuardCard(report, { showCard });
    const slot = h('div', { class: 'bk-tg-slot' });
    import('../components/trope-guard-card.js').then((mod) => {
        tropeCardModule = mod;
        const card = mod.renderTropeGuardCard(report, { showCard });
        if (card) slot.replaceChildren(card);
    }).catch(() => {});
    return slot;
}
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

function safeWebUrl(url) {
    const text = String(url || '').trim();
    return /^https?:\/\/\S+$/i.test(text) ? text : '';
}

function pageCitations(sources) {
    const items = (Array.isArray(sources) ? sources : [])
        .map(source => ({ title: String(source?.title || '').trim(), url: safeWebUrl(source?.url) }))
        .filter(source => source.title && source.url);
    if (!items.length) return null;
    return h('details', { class: 'bk-web-citations', dataset: { bkWebCitations: 'true' } }, [
        h('summary', { class: 'bk-web-citations-summary', text: items.length === 1 ? '1 web source' : `${items.length} web sources` }),
        h('ul', { class: 'bk-web-citations-list', 'data-i18n-ignore': 'true' }, items.map(item => h('li', { class: 'bk-web-citation-item' }, [
            h('a', { class: 'bk-web-citation-link', href: item.url, target: '_blank', rel: 'noopener noreferrer', text: item.title }),
        ]))),
    ]);
}

function latestTurn(view) {
    const turns = Array.isArray(view?.state?.turns) ? view.state.turns : [];
    return turns.reduce((last, turn) => (Number(turn.n) > Number(last?.n || 0) ? turn : last), null);
}

/**
 * Default Visual Novel page-turn flow for the Table view.
 * Shows only the active turn (or opening / battle round) one speaker beat per page,
 * followed by a dedicated Choices page, with a lazy Log button for re-reading past turns.
 */
export function createStoryPages({
    choicesBox,
    kittyless = false,
    onBeatChange,
    onOpenLog,
} = {}) {
    let lastContentKey = '';
    let lastBaseKey = '';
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
            onBeatChange?.(item?.beat ?? null, item?.kind ?? 'beat');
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

        const shortReport = document.getElementById('bk-root')?.dataset?.bkBReport === 'short';
        const showTropeCard = state.table?.tropeGuard?.showCard !== false;

        if (battle) {
            const rBeats = battleView?.reportBeats?.(view, { short: shortReport }) || [];
            const nBeats = paginateIfNeeded(beatsForLines(battle.lines, battle.narration, view));
            const combined = [...rBeats, ...nBeats];
            const battleTropeCard = renderTropeCardSlot(battle.tropeGuard, { showCard: showTropeCard });
            allBeats.push(...combined);
            for (let i = 0; i < combined.length; i += 1) {
                const beat = combined[i];
                const isLast = i === combined.length - 1;
                pages.push({
                    kind: 'beat',
                    label: beat.speakerName,
                    beat,
                    node: h('div', { class: 'bk-page-inner bk-entry is-battle', 'data-i18n-ignore': 'true' }, [
                        renderBubble(beat, { kittyless }),
                        isLast ? battleTropeCard : null,
                    ].filter(Boolean)),
                });
            }
            if (state.phase === 'narrating' && workingNode) {
                pages.push({
                    kind: 'working',
                    label: 'Game Master working',
                    node: h('div', { class: 'bk-page-inner bk-page-working' }, [workingNode]),
                });
            }
            baseKey = `battle:${battle.encounterId}:${battle.round}:${battle.report?.round || 0}:${combined.length}:${pageLimit}`;
            contentKey = `${baseKey}:${state.phase}`;
        } else if (isOpeningWaiting && workingNode) {
            pages.push({
                kind: 'working',
                label: 'Setting the scene',
                node: h('div', { class: 'bk-page-inner bk-page-working' }, [workingNode]),
            });
            baseKey = 'opening:pending';
            contentKey = 'opening:pending';
        } else if (pendingRuling && !turns.some(turn => turn.n === pendingRuling.n)) {
            const ruling = tray(pendingRuling, names);
            if (ruling && rolledShown !== pendingRuling.n) ruling.dataset.bkFresh = 'true';
            setRolledShown(pendingRuling.n);
            const children = [ruling].filter(Boolean);
            if (pendingRuling.spoken) {
                const spokenBeat = {
                    kind: 'spoken',
                    tag: 'player',
                    role: 'player',
                    speakerId: 'pc',
                    speakerName: personaNameOf(view),
                    roleLabel: 'Your character',
                    expression: 'neutral',
                    portraitUrl: personaSpriteOf(view, 'neutral'),
                    isSpriteArt: hasPersonaSpriteArt(view),
                    isCatArt: false,
                    text: pendingRuling.spoken,
                    badge: 'You said',
                    badgeTone: 'player',
                };
                allBeats.push(spokenBeat);
                children.push(renderBubble(spokenBeat, { kittyless }));
            }
            pages.push({
                kind: 'beat',
                label: 'Resolving turn',
                node: h('div', { class: 'bk-page-inner bk-entry is-pending', 'data-i18n-ignore': 'true' }, children),
            });
            if (state.phase === 'narrating' && workingNode) {
                pages.push({
                    kind: 'working',
                    label: 'Writing',
                    node: h('div', { class: 'bk-page-inner bk-page-working' }, [workingNode]),
                });
            }
            baseKey = `pending:${pendingRuling.n}`;
            contentKey = `pending:${pendingRuling.n}:${state.phase}`;
        } else {
            clearPending?.();
            const newest = latestTurn(view);
            if (newest) {
                const beats = paginateIfNeeded(beatsForTurn(newest, view));
                allBeats.push(...beats);
                const citations = pageCitations(newest.webSources);
                const tropeCard = renderTropeCardSlot(newest.tropeGuard, { showCard: showTropeCard });
                if (!beats.length) {
                    pages.push({
                        kind: 'beat',
                        label: `Turn ${newest.n}`,
                        node: h('div', { class: 'bk-page-inner bk-entry', dataset: { turn: String(newest.n) }, 'data-i18n-ignore': 'true' }, [
                            tray(newest, names),
                            citations,
                            tropeCard,
                        ].filter(Boolean)),
                    });
                } else {
                    for (let i = 0; i < beats.length; i += 1) {
                        const beat = beats[i];
                        const isFirst = i === 0;
                        const isLast = i === beats.length - 1;
                        pages.push({
                            kind: 'beat',
                            label: beat.speakerName,
                            beat,
                            node: h('div', {
                                class: 'bk-page-inner bk-entry',
                                dataset: { turn: String(newest.n) },
                                'data-i18n-ignore': 'true',
                            }, [
                                isFirst ? tray(newest, names) : null,
                                renderBubble(beat, { kittyless }),
                                isLast ? citations : null,
                                isLast ? tropeCard : null,
                            ].filter(Boolean)),
                        });
                    }
                }
                baseKey = `turn:${newest.n}:${beats.length}:${pageLimit}`;
                contentKey = `${baseKey}:${state.phase}`;
            } else {
                const openingBeats = paginateIfNeeded(beatsForOpening(view));
                allBeats.push(...openingBeats);
                const citations = pageCitations(state.opening?.webSources);
                const tropeCard = renderTropeCardSlot(state.opening?.tropeGuard, { showCard: showTropeCard });
                for (let i = 0; i < openingBeats.length; i += 1) {
                    const beat = openingBeats[i];
                    const isLast = i === openingBeats.length - 1;
                    pages.push({
                        kind: 'beat',
                        label: beat.speakerName,
                        beat,
                        node: h('div', { class: 'bk-page-inner bk-opening', 'data-i18n-ignore': 'true' }, [
                            renderBubble(beat, { kittyless }),
                            isLast ? citations : null,
                            isLast ? tropeCard : null,
                        ].filter(Boolean)),
                    });
                }
                baseKey = `opening:${state.opening?.source || ''}:${openingBeats.length}:${pageLimit}`;
                contentKey = `${baseKey}:${state.phase}`;
            }

            if (workingNode && (state.phase === 'narrating' || state.phase === 'rerolling' || state.status === 'ending' || state.phase === 'ending')) {
                const label = state.phase === 'rerolling'
                    ? 'Dealing choices'
                    : ((state.status === 'ending' || state.phase === 'ending') ? 'Writing epilogue' : 'Writing');
                pages.push({
                    kind: 'working',
                    label,
                    node: h('div', { class: 'bk-page-inner bk-page-working' }, [workingNode]),
                });
            }
        }

        choicesPageIndex = -1;
        if (hasChoices) {
            choicesPageIndex = pages.length;
            pages.push({
                kind: 'choices',
                label: battle ? 'Your move' : 'Choices',
                className: 'bk-page--choices',
                node: h('div', { class: 'bk-page-inner bk-page-choices' }, [choicesBox]),
            });
        }

        const urls = collectPortraitUrls(allBeats, view);
        warmPortraitUrls(urls);
        keepLoadedImages(pager.track, pages.map((page) => page.node));

        const sameContent = contentKey === lastContentKey;
        const sameBase = Boolean(baseKey) && baseKey === lastBaseKey;
        if (!sameBase) {
            returnToChoices = false;
        } else if (state.phase === 'rerolling' && wasOnChoices) {
            returnToChoices = true;
        }
        let jumpTo = 0;
        if (sameContent) {
            jumpTo = Math.min(pager.index(), Math.max(0, pages.length - 1));
        } else if (sameBase && hasChoices && choicesPageIndex >= 0 && (returnToChoices || wasOnChoices)) {
            jumpTo = choicesPageIndex;
            returnToChoices = false;
        } else if (pages.length && pages[pages.length - 1].kind === 'working') {
            jumpTo = pages.length - 1;
        }
        lastContentKey = contentKey;
        lastBaseKey = baseKey;
        logBtn.hidden = !turns.length && !beatsForOpening(view).length;

        pager.setPages(pages, { jumpTo, instant: true, silent: true });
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
