import { h } from '../ui.js';

function verdictTone(verdict) {
    if (verdict === 'Slipped') return 'slipped';
    if (verdict === 'Close') return 'close';
    return 'clear';
}

function verdictSummaryText(report) {
    if (report.rewritten) return 'Steered clear after 1 rewrite';
    if (report.verdict === 'Slipped') {
        const count = report.caught.length;
        return count === 1 ? '1 trope spotted' : `${count || 'Stale'} tropes spotted`;
    }
    if (report.verdict === 'Close') {
        const count = report.atRisk.length;
        return count === 1 ? '1 trope leaning close' : `${count || 'Close'} tropes leaning close`;
    }
    return 'Clear of watched tropes';
}

function sectionBlock(title, items, className) {
    if (!Array.isArray(items) || !items.length) return null;
    return h('div', { class: `bk-tg-sec ${className}` }, [
        h('div', { class: 'bk-tg-sec-title', text: title }),
        h('ul', { class: 'bk-tg-list' }, items.map(item => h('li', { class: 'bk-tg-item', text: item }))),
    ]);
}

/**
 * Renders the Trope Guard Verdict card for an opening, turn, or battle round.
 * Returns null when no verdict is attached or the player hid the card.
 */
export function renderTropeGuardCard(report, { showCard = true } = {}) {
    if (!showCard || !report || typeof report !== 'object' || !report.verdict) return null;
    const tone = verdictTone(report.verdict);
    const hasDetails = (report.caught?.length || 0) > 0
        || (report.atRisk?.length || 0) > 0
        || (report.pivots?.length || 0) > 0
        || Boolean(report.rewriteNote);

    const header = h('div', { class: 'bk-tg-hd' }, [
        h('span', { class: 'bk-tg-title' }, [
            h('i', { class: 'fa-solid fa-shield-cat bk-tg-ico', 'aria-hidden': 'true' }),
            h('span', { text: 'Trope Guard' }),
        ]),
        h('span', {
            class: `bk-tg-verdict is-${tone}`,
            text: report.verdict,
        }),
        report.rewritten
            ? h('span', { class: 'bk-tg-badge is-rewritten', text: 'Rewritten' })
            : null,
    ]);

    const summary = h('p', { class: 'bk-tg-summary', text: verdictSummaryText(report) });

    if (!hasDetails) {
        return h('aside', {
            class: `bk-tg is-${tone}`,
            dataset: { bkTropeGuard: tone },
            'aria-label': 'Trope Guard verdict',
        }, [header, summary]);
    }

    const details = h('details', {
        class: 'bk-tg-details',
        open: report.verdict === 'Slipped' && !report.rewritten ? '' : null,
    }, [
        h('summary', { class: 'bk-tg-more', text: 'See verdict notes' }),
        h('div', { class: 'bk-tg-body', 'data-i18n-ignore': 'true' }, [
            sectionBlock('Caught', report.caught, 'is-caught'),
            sectionBlock('At risk', report.atRisk, 'is-risk'),
            sectionBlock('Fresh pivots', report.pivots, 'is-pivots'),
            report.rewriteNote
                ? h('p', { class: 'bk-tg-note', text: report.rewriteNote })
                : null,
        ].filter(Boolean)),
    ]);

    return h('aside', {
        class: `bk-tg is-${tone}`,
        dataset: { bkTropeGuard: tone },
        'aria-label': 'Trope Guard verdict',
    }, [header, summary, details]);
}
