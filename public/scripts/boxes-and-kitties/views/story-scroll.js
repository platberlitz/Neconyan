import { clear, h } from '../ui.js';
import { tray } from '../components/tray.js';
import { spokenLine } from '../components/speech.js';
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
            query: String(source?.query || '').trim(),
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

function scrollNarration(turn, speaker) {
    const lines = Array.isArray(turn?.lines) ? turn.lines.filter(line => line && typeof line.text === 'string' && line.text.trim()) : [];
    const hasPlayerLine = lines.some(line => line.tag === 'player');
    if (!hasPlayerLine) return narrationBlock(turn?.narration);
    return h('div', { class: 'bk-narration', 'data-i18n-ignore': 'true' }, lines.map(line => {
        if (line.tag === 'player') {
            return h('div', { class: 'bk-scroll-player-line', dataset: { bkTag: 'player' } }, [
                h('div', { class: 'bk-scroll-player-head' }, [
                    h('strong', { text: speaker || 'You' }),
                    h('span', { class: 'bk-bubble-badge', text: 'Written by the Game Master' }),
                ]),
                h('p', { text: line.text }),
            ]);
        }
        return h('p', { text: line.text });
    }));
}

function turnEntry(turn, names, speaker) {
    return h('article', { class: 'bk-entry', dataset: { turn: String(turn.n) } }, [
        tray(turn, names),
        spokenLine(speaker, turn.spoken),
        scrollNarration(turn, speaker),
        webCitations(turn.webSources),
    ].filter(Boolean));
}

/**
 * Classic continuous vertical scroll renderer. Lazy-loaded only when the user
 * picks Classic scroll in Table Studio (type.flow = 'scroll').
 */
export function renderScrollStory({
    story,
    scroller,
    view,
    names,
    speaker,
    battleView,
    pendingRuling,
    rolledShown,
    setRolledShown,
    clearPending,
    isOpeningWaiting,
    workingNode = null,
}) {
    const state = view.state;
    const turns = Array.isArray(state.turns) ? state.turns : [];
    const atBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 48;
    clear(story);
    if (state?.mode === 'battle' && state.battle) {
        const report = battleView?.report(view);
        if (report) story.append(report);
        if (state.battle.narration) story.append(h('article', { class: 'bk-entry is-battle' }, [narrationBlock(state.battle.narration)]));
        if (state.phase === 'narrating' && workingNode) story.append(workingNode);
        return;
    }
    if (isOpeningWaiting) {
        if (workingNode) story.append(workingNode);
        return;
    }
    if (state.opening?.text && (!turns.length || turns[0].n === 1)) {
        story.append(narrationBlock(state.opening.text, 'bk-narration bk-opening'));
        const openingSources = webCitations(state.opening.webSources);
        if (openingSources) story.append(openingSources);
    }
    for (const turn of turns) story.append(turnEntry(turn, names, speaker));
    if (pendingRuling && !turns.some(turn => turn.n === pendingRuling.n)) {
        const ruling = tray(pendingRuling, names);
        if (rolledShown !== pendingRuling.n) ruling.dataset.bkFresh = 'true';
        setRolledShown(pendingRuling.n);
        story.append(h('article', { class: 'bk-entry is-pending' }, [ruling, spokenLine(speaker, pendingRuling.spoken)].filter(Boolean)));
    } else {
        clearPending();
    }
    if (workingNode && (state.phase === 'narrating' || state.phase === 'rerolling' || state.status === 'ending' || state.phase === 'ending')) {
        story.append(workingNode);
    }
    if (atBottom && story.childElementCount > 1) scroller.scrollTop = scroller.scrollHeight;
}
