import { clear, h } from '../ui.js';
import { tray } from '../components/tray.js';
import { spokenLine } from '../components/speech.js';
import { renderAside, renderBubble } from '../components/bubble.js';
import { beatsForLines, beatsForOpening, beatsForTurn } from '../shared/beats.js';
import { paragraphs } from '../shared/narration-format.js';

export function narrationBlock(text, className = 'bk-narration') {
    const parts = paragraphs(text);
    if (!parts.length) return null;
    return h('div', { class: className, 'data-i18n-ignore': 'true' }, parts.map(part => h('p', { text: part })));
}

function safeWebUrl(url) {
    const text = String(url || '').trim();
    return /^https?:\/\/\S+$/i.test(text) ? text : '';
}

export function webCitations(sources) {
    const items = (Array.isArray(sources) ? sources : [])
        .map(source => ({
            title: String(source?.title || '').trim(),
            url: safeWebUrl(source?.url),
        }))
        .filter(source => source.title && source.url);
    if (!items.length) return null;
    return h('details', { class: 'bk-web-citations', dataset: { bkWebCitations: 'true' } }, [
        h('summary', { class: 'bk-web-citations-summary', text: items.length === 1 ? '1 web source' : `${items.length} web sources` }),
        h('ul', { class: 'bk-web-citations-list', 'data-i18n-ignore': 'true' }, items.map(item => h('li', { class: 'bk-web-citation-item' }, [
            h('a', {
                class: 'bk-web-citation-link',
                href: item.url,
                target: '_blank',
                rel: 'noopener noreferrer',
                text: item.title,
            }),
        ]))),
    ]);
}

export const compactBeat = kittyless => beat => (beat.tag === 'aside' ? renderAside(beat, null, { kittyless, compact: true })[1] : renderBubble(beat, { kittyless, compact: true }));
const IGNORE = { 'data-i18n-ignore': 'true' };
let lastBeat = null;

function scrollBeats(beats, { kittyless = false, className = 'bk-scroll-beats' } = {}) {
    if (!beats.length) return null;
    lastBeat = beats[beats.length - 1];
    return h('div', { class: className, ...IGNORE }, beats.map(compactBeat(kittyless)));
}

function turnEntry(turn, view, names, speaker, kittyless) {
    const beats = beatsForTurn(turn, view);
    const body = beats.length
        ? scrollBeats(beats, { kittyless })
        : narrationBlock(turn?.narration);
    return h('article', { class: 'bk-entry', dataset: { turn: String(turn.n) }, ...IGNORE }, [
        tray(turn, names, { kittyless }),
        !beats.some(beat => beat.kind === 'spoken' || beat.tag === 'spoken') ? spokenLine(speaker, turn.spoken) : null,
        body,
        webCitations(turn.webSources),
    ].filter(Boolean));
}

function markWorkingCompact(workingNode, compact) {
    if (!workingNode) return;
    workingNode.classList?.toggle('bk-working-compact', Boolean(compact));
    if (compact) workingNode.dataset.bkCompact = 'true';
    else delete workingNode.dataset.bkCompact;
}

export function renderScrollStory({
    story, scroller, view, names, speaker, battleView, pendingRuling,
    rolledShown, setRolledShown, clearPending, isOpeningWaiting,
    workingNode = null, liveStory = null, kittyless = false,
}) {
    const state = view.state;
    const turns = Array.isArray(state.turns) ? state.turns : [];
    const liveBlock = cls => liveStory?.scrollNodes?.(cls) || null;
    const atBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 48;
    const shown = () => liveStory?.latestBeat?.() || lastBeat;
    lastBeat = null;
    clear(story);
    if (state?.mode === 'battle' && state.battle) {
        const report = battleView?.report(view);
        if (report) {
            report.dataset.i18nIgnore = 'true';
            story.append(report);
        }
        const live = state.phase === 'narrating' ? liveBlock() : null;
        if (live) {
            story.append(h('article', { class: 'bk-entry is-battle is-live' }, [live]));
        } else {
            const bBeats = beatsForLines(state.battle.lines, state.battle.narration, view);
            const body = bBeats.length ? scrollBeats(bBeats, { kittyless }) : narrationBlock(state.battle.narration);
            if (body) story.append(h('article', { class: 'bk-entry is-battle' }, [body]));
        }
        if (state.phase === 'narrating' && workingNode) {
            markWorkingCompact(workingNode, Boolean(live || report));
            story.append(workingNode);
        }
        if (atBottom && story.childElementCount > 0) scroller.scrollTop = scroller.scrollHeight;
        return shown();
    }
    if (isOpeningWaiting) {
        const live = liveBlock('bk-scroll-beats bk-opening is-live');
        if (live) story.append(live);
        if (workingNode) {
            markWorkingCompact(workingNode, Boolean(live));
            story.append(workingNode);
        }
        if (atBottom && story.childElementCount > 0) scroller.scrollTop = scroller.scrollHeight;
        return shown();
    }
    if (state.opening?.text && (!turns.length || turns[0].n === 1)) {
        const openingBeats = beatsForOpening(view);
        const openingNode = openingBeats.length
            ? scrollBeats(openingBeats, { kittyless, className: 'bk-scroll-beats bk-opening' })
            : narrationBlock(state.opening.text, 'bk-narration bk-opening');
        if (openingNode) story.append(openingNode);
        const openingSources = webCitations(state.opening.webSources);
        if (openingSources) story.append(openingSources);
    }
    for (const turn of turns) story.append(turnEntry(turn, view, names, speaker, kittyless));
    const isActiveWrite = state.phase === 'narrating' || state.status === 'ending' || state.phase === 'ending';
    if (pendingRuling && !turns.some(turn => turn.n === pendingRuling.n)) {
        const ruling = tray(pendingRuling, names, { kittyless });
        if (ruling && rolledShown !== pendingRuling.n) ruling.dataset.bkFresh = 'true';
        setRolledShown(pendingRuling.n);
        story.append(h('article', { class: 'bk-entry is-pending', ...IGNORE }, [ruling, spokenLine(speaker, pendingRuling.spoken), liveBlock()].filter(Boolean)));
    } else {
        clearPending();
        const live = isActiveWrite ? liveBlock() : null;
        if (live) story.append(h('article', { class: 'bk-entry is-live' }, [live]));
    }
    if (workingNode && (isActiveWrite || state.phase === 'rerolling')) {
        markWorkingCompact(workingNode, story.childElementCount > 0);
        story.append(workingNode);
    }
    if (atBottom && story.childElementCount > 1) scroller.scrollTop = scroller.scrollHeight;
    return shown();
}
