import { h } from '../ui.js';

const VERDICT_META = {
    clear: { label: 'Clear', tone: 'clear' },
    close: { label: 'Close', tone: 'close' },
    slipped: { label: 'Slipped', tone: 'slipped' },
};

function listSection(title, items) {
    if (!Array.isArray(items) || !items.length) return null;
    return h('div', { class: 'bk-tg-section' }, [
        h('span', { class: 'bk-tg-section-label', text: title }),
        h('ul', { class: 'bk-tg-list' }, items.map(item => h('li', { text: item }))),
    ]);
}

export function renderTropeGuardCard(report, { showCard = true } = {}) {
    if (!showCard || !report || typeof report !== 'object') return null;
    const verdict = VERDICT_META[report.verdict];
    if (!verdict) return null;
    const caught = Array.isArray(report.caught) ? report.caught : [];
    const atRisk = Array.isArray(report.atRisk) ? report.atRisk : [];
    const pivots = Array.isArray(report.pivots) ? report.pivots : [];
    const hasDetails = caught.length > 0 || atRisk.length > 0 || pivots.length > 0;
    const header = h('div', { class: 'bk-tg-head' }, [
        h('span', { class: 'bk-tg-title', text: 'Trope Guard' }),
        h('span', { class: 'bk-tg-verdict', dataset: { bkTgVerdict: verdict.tone }, text: verdict.label }),
        report.rewritten ? h('span', { class: 'bk-tg-rewritten', text: 'Rewritten' }) : null,
    ].filter(Boolean));
    const card = h('aside', {
        class: 'bk-tg',
        dataset: { bkTgVerdict: verdict.tone, bkTgRewritten: report.rewritten ? 'true' : 'false' },
        'aria-label': `Trope Guard: ${verdict.label}`,
    }, [header]);
    if (report.reason) card.append(h('p', { class: 'bk-tg-reason', text: report.reason }));
    if (hasDetails) {
        const body = h('div', { class: 'bk-tg-body' }, [
            listSection('Caught', caught),
            listSection('At risk', atRisk),
            listSection('Fresh pivots', pivots),
        ].filter(Boolean));
        const details = h('details', { class: 'bk-tg-details' }, [
            h('summary', { class: 'bk-tg-summary', text: verdict.tone === 'clear' ? 'Trope Guard notes' : 'See caught tropes and fresh pivots' }),
            body,
        ]);
        if (verdict.tone !== 'clear') details.open = true;
        card.append(details);
    }
    return card;
}
