import { button, h, icon, sectionTitle } from '../ui.js';
import { tray } from '../components/tray.js';
import { beatsForOpening, beatsForTurn } from '../shared/beats.js';
import { compactBeat, webCitations } from './story-scroll.js';

/**
 * Lazy-loaded Story Log / Re-read sheet. Opens a modal dialog over the table
 * so players in Book pages mode can re-read the opening and earlier turns at any time.
 */
export function openRelog({ view, names, kittyless = false, trigger = null, root = null, older = null } = {}) {
    const host = root || document.getElementById('bk-root') || document.body;
    const existing = host.querySelector('dialog.bk-relog');
    if (existing) existing.remove();

    const beat = compactBeat(kittyless);
    const section = (cls, dataset, children) => h(cls === 'bk-opening' ? 'section' : 'article', { class: `bk-relog-section ${cls}`, dataset, 'data-i18n-ignore': 'true' }, children.filter(Boolean));
    const turnSection = turn => section('bk-entry', { turn: String(turn.n) }, [tray(turn, names, { open: true }), ...beatsForTurn(turn, view).map(beat), webCitations(turn.webSources)]);

    const body = h('div', { class: 'bk-relog-body' });
    const openingBeats = beatsForOpening(view);
    if (openingBeats.length) {
        body.append(section('bk-opening', null, [sectionTitle('Opening'), ...openingBeats.map(beat), webCitations(view?.state?.opening?.webSources)]));
    }

    const turns = Array.isArray(view?.state?.turns) ? view.state.turns : [];
    let first = Number(turns[0]?.n) || 0;
    const earlier = first > 1 && older ? button('Earlier turns', {
        variant: 'menu',
        iconName: 'fa-angles-up',
        className: 'bk-relog-older',
        onclick: async () => {
            earlier.disabled = true;
            const page = await older(first).catch(() => null);
            earlier.disabled = false;
            if (!page) return;
            const fresh = (page.turns || []).filter(turn => turn.n < first);
            earlier.parentNode.after(...fresh.map(turnSection));
            first = Number(fresh[0]?.n) || first;
            if (!page.more || !fresh.length || first <= 1) {
                earlier.parentNode.remove();
                closeBtn.focus({ preventScroll: true });
            }
        },
    }) : null;
    if (earlier) body.append(h('div', { class: 'bk-relog-section' }, [earlier]));
    body.append(...turns.map(turnSection));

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
