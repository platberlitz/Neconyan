import { button, h, icon, sectionTitle } from '../ui.js';
import { tray } from '../components/tray.js';
import { renderBubble } from '../components/bubble.js';
import { beatsForOpening, beatsForTurn } from '../shared/beats.js';

function safeWebUrl(url) {
    const text = String(url || '').trim();
    return /^https?:\/\/\S+$/i.test(text) ? text : '';
}

function relogCitations(sources) {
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

/**
 * Lazy-loaded Story Log / Re-read sheet. Opens a modal dialog over the table
 * so players in Book pages mode can re-read the opening and earlier turns at any time.
 */
export function openRelog({ view, names, kittyless = false, trigger = null, root = null } = {}) {
    const host = root || document.getElementById('bk-root') || document.body;
    const existing = host.querySelector('dialog.bk-relog');
    if (existing) existing.remove();

    const body = h('div', { class: 'bk-relog-body', 'data-i18n-ignore': 'true' });
    const openingBeats = beatsForOpening(view);
    if (openingBeats.length) {
        body.append(h('section', { class: 'bk-relog-section bk-opening' }, [
            sectionTitle('Opening'),
            ...openingBeats.map(beat => renderBubble(beat, { kittyless, compact: true })),
            relogCitations(view?.state?.opening?.webSources),
        ].filter(Boolean)));
    }

    const turns = Array.isArray(view?.state?.turns) ? view.state.turns : [];
    for (const turn of turns) {
        const turnBeats = beatsForTurn(turn, view);
        body.append(h('article', { class: 'bk-relog-section bk-entry', dataset: { turn: String(turn.n) } }, [
            tray(turn, names),
            ...turnBeats.map(beat => renderBubble(beat, { kittyless, compact: true })),
            relogCitations(turn.webSources),
        ].filter(Boolean)));
    }

    if (!body.childElementCount) {
        body.append(h('p', { class: 'bk-quiet', text: 'Nothing written yet.' }));
    }

    let dialog;
    function close() {
        if (!dialog) return;
        if (dialog.open) dialog.close();
        dialog.remove();
        trigger?.focus?.({ preventScroll: true });
    }

    const closeBtn = button('Close', {
        variant: 'menu',
        iconName: 'fa-xmark',
        className: 'bk-relog-close',
        onclick: () => close(),
    });

    dialog = h('dialog', {
        class: 'popup bk-relog',
        'aria-label': 'Story so far',
    }, [
        h('div', { class: 'bk-relog-panel' }, [
            h('header', { class: 'bk-relog-head' }, [
                h('div', { class: 'bk-relog-title' }, [icon('fa-book-open'), sectionTitle('Story so far')]),
                closeBtn,
            ]),
            body,
        ]),
    ]);

    dialog.addEventListener('cancel', event => {
        event.preventDefault();
        close();
    });
    dialog.addEventListener('click', event => {
        if (event.target === dialog) close();
    });

    host.append(dialog);
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', 'open');
    closeBtn.focus({ preventScroll: true });
    return { dialog, close };
}
