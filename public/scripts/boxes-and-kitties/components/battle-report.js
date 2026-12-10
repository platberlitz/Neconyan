import { button, h, icon, sectionTitle } from '../ui.js';

const OUTCOMES = Object.freeze([
    ['CRITICAL SUCCESS', 'critical', 'Perfect'],
    ['CRITICAL', 'fumble', 'Goes badly wrong'],
    ['PARTIAL', 'partial', 'Partly'],
    ['SUCCESS', 'success', 'Lands'],
    ['FAIL', 'fail', 'Misses'],
]);

export const REPORT_PHONE_LINES = 3;

function outcomeOf(text) {
    const value = String(text ?? '').toUpperCase();
    for (const [needle, key, word] of OUTCOMES) {
        if (value.includes(needle)) return { key, word };
    }
    return { key: 'none', word: '' };
}

function lineText(action) {
    const what = `${action.name}: ${action.verb}${action.targetName ? ` on ${action.targetName}` : ''}.`;
    const roll = action.roll === null || action.roll === undefined ? '' : `Roll ${action.roll} vs ${action.target}.`;
    const detail = action.detail ? `${action.detail.charAt(0).toUpperCase()}${action.detail.slice(1)}${/[.!?]$/.test(action.detail) ? '' : '.'}` : '';
    return { what, roll, detail };
}

function actionItem(action) {
    const outcome = outcomeOf(action.outcome);
    const { what, roll, detail } = lineText(action);
    return h('li', { class: 'bk-report-line', dataset: { bkSide: action.side || 'foe', bkOutcome: outcome.key } }, [
        action.fumble || outcome.key === 'fumble' ? h('span', { class: 'bk-fumble', text: 'Fumble' }) : null,
        h('span', { class: 'bk-report-what', text: what }),
        roll ? h('span', { class: 'bk-report-roll bk-num', text: roll }) : null,
        outcome.word ? h('strong', { class: 'bk-report-outcome', text: outcome.word }) : null,
        detail ? h('span', { class: 'bk-report-detail', text: detail }) : null,
    ]);
}

function sideLine(actions, side, label) {
    const mine = actions.filter(action => (action.side || 'foe') === side);
    if (!mine.length) return null;
    const landed = mine.filter(action => ['critical', 'success', 'partial'].includes(outcomeOf(action.outcome).key)).length;
    const checked = mine.filter(action => action.roll !== null && action.roll !== undefined).length;
    const tally = checked ? `${landed} of ${checked} landed` : `${mine.length} moved`;
    return h('li', { class: 'bk-report-line', dataset: { bkSide: side } }, [
        h('span', { class: 'bk-report-what', text: `${label}: ${tally}.` }),
        h('span', { class: 'bk-report-detail', text: mine.map(action => `${action.name} ${outcomeOf(action.outcome).word.toLowerCase() || 'moves'}`).join(', ') }),
    ]);
}

// Section 8.20.1: the round in tally voice, shown before the prose. MUST SHOW items always stay in view.
export function battleReport(report, { short = false } = {}) {
    if (!report || !report.actions?.length) return null;
    const lines = h('ol', { class: 'bk-report-lines', 'aria-label': `Round ${report.round}` }, report.actions.map(actionItem));
    const brief = h('ul', { class: 'bk-report-short' }, [
        sideLine(report.actions, 'party', 'Your side'),
        sideLine(report.actions, 'foe', 'Their side'),
    ]);
    const musts = report.mustShow?.length
        ? h('ul', { class: 'bk-report-musts', 'aria-label': 'What happened' }, report.mustShow.map(item => h('li', { text: item })))
        : null;
    const section = h('section', {
        class: 'bk-report',
        'aria-label': 'Battle report',
        dataset: { bkRound: String(report.round), bkShort: String(short) },
    }, [
        h('div', { class: 'bk-report-head' }, [icon('fa-scroll'), sectionTitle(`Round ${report.round} report`)]),
        lines,
        brief,
        musts,
    ]);
    if (report.actions.length > REPORT_PHONE_LINES) {
        const more = button('Whole report', {
            className: 'bk-report-more',
            iconName: 'fa-chevron-down',
            'aria-expanded': 'false',
            onclick: () => {
                const open = section.dataset.bkExpanded !== 'true';
                section.dataset.bkExpanded = String(open);
                more.setAttribute('aria-expanded', String(open));
            },
        });
        section.append(more);
    }
    return section;
}
