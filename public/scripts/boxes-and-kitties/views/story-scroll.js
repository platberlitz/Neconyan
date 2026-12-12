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

function turnEntry(turn, names, speaker) {
    return h('article', { class: 'bk-entry', dataset: { turn: String(turn.n) } }, [
        tray(turn, names),
        spokenLine(speaker, turn.spoken),
        narrationBlock(turn.narration),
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
    writingNote,
    gmDisplayName,
}) {
    const state = view.state;
    const turns = Array.isArray(state.turns) ? state.turns : [];
    const atBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 48;
    clear(story);
    if (state?.mode === 'battle' && state.battle) {
        const report = battleView?.report(view);
        if (report) story.append(report);
        if (state.battle.narration) story.append(h('article', { class: 'bk-entry is-battle' }, [narrationBlock(state.battle.narration)]));
        if (state.phase === 'narrating') story.append(writingNote('The Game Master is writing what happens next.'));
        return;
    }
    if (isOpeningWaiting()) {
        story.append(writingNote(`${gmDisplayName} is setting the scene...`, { bkOpeningPending: 'true' }));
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
    if (state.phase === 'narrating') story.append(writingNote('The Game Master is writing what happens next.'));
    if (state.phase === 'rerolling') story.append(writingNote('The Game Master is dealing new choices.'));
    if (state.status === 'ending' || state.phase === 'ending') story.append(writingNote('The Game Master is writing the epilogue.'));
    if (atBottom && story.childElementCount > 1) scroller.scrollTop = scroller.scrollHeight;
}
