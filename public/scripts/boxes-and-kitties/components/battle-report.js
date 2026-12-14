import { button, h, icon, sectionTitle } from '../ui.js';
import { calloutPlaque } from './callout.js';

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
    const isCallout = action.verb === 'GM Call-out' || Boolean(action.callout);
    const dataset = { bkSide: action.side || 'foe', bkOutcome: outcome.key };
    if (isCallout) dataset.bkCallout = 'true';
    return h('li', { class: 'bk-report-line', dataset }, [
        isCallout ? h('span', { class: 'bk-callout-badge', text: 'GM Call-out' }) : null,
        !isCallout && (action.fumble || outcome.key === 'fumble') ? h('span', { class: 'bk-fumble', text: 'Fumble' }) : null,
        h('span', { class: 'bk-report-what', text: what }),
        roll ? h('span', { class: 'bk-report-roll bk-num', text: roll }) : null,
        outcome.word ? h('strong', { class: 'bk-report-outcome', text: outcome.word }) : null,
        detail ? h('span', { class: 'bk-report-detail', text: detail }) : null,
    ].filter(Boolean));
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
export function battleReport(report, { short = false, callout = null } = {}) {
    if (!report || !report.actions?.length) return null;
    const activeCallout = callout || report.callout || null;
    const lines = h('ol', { class: 'bk-report-lines', 'aria-label': `Round ${report.round}` }, report.actions.map(actionItem));
    const brief = h('ul', { class: 'bk-report-short' }, [
        sideLine(report.actions, 'party', 'Your side'),
        sideLine(report.actions, 'foe', 'Their side'),
    ]);
    const musts = report.mustShow?.length
        ? h('ul', { class: 'bk-report-musts', 'aria-label': 'What happened' }, report.mustShow.map(item => h('li', { text: item })))
        : null;
    const dataset = { bkRound: String(report.round), bkShort: String(short) };
    if (activeCallout) dataset.bkCallout = 'true';
    const section = h('section', {
        class: 'bk-report',
        'aria-label': 'Battle report',
        dataset,
    }, [
        h('div', { class: 'bk-report-head' }, [icon('fa-scroll'), sectionTitle(`Round ${report.round} report`)]),
        activeCallout ? calloutPlaque(activeCallout) : null,
        lines,
        brief,
        musts,
    ].filter(Boolean));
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

/**
 * Turns a settled battle round report into discrete speaker/tally beats for
 * Battle's page-turn flow. MUST SHOW items always come through as their own beat.
 */
export function reportBeats(report, { short = false, callout = null } = {}) {
    if (!report || !report.actions?.length) return [];
    const beats = [];
    const activeCallout = callout || report.callout || null;
    if (activeCallout) {
        const hook = activeCallout.gmLine || activeCallout.inCharacterHook || activeCallout.reason || 'The Game Master calls out that shortcut.';
        beats.push({
            kind: 'report',
            tag: 'report',
            role: 'gm',
            speakerId: 'gm',
            speakerName: 'GM Call-out',
            roleLabel: `Round ${report.round}`,
            text: hook,
            roll: '',
            outcomeWord: activeCallout.lethalAllowed ? 'Lethal in this fight' : '',
            detail: activeCallout.reason && activeCallout.reason !== hook ? activeCallout.reason : '',
            fumble: false,
            callout: true,
        });
    }
    if (short) {
        for (const [side, label] of [['party', 'Your side'], ['foe', 'Their side']]) {
            const mine = report.actions.filter(action => (action.side || 'foe') === side);
            if (!mine.length) continue;
            const landed = mine.filter(action => ['critical', 'success', 'partial'].includes(outcomeOf(action.outcome).key)).length;
            const checked = mine.filter(action => action.roll !== null && action.roll !== undefined).length;
            const tally = checked ? `${landed} of ${checked} landed` : `${mine.length} moved`;
            beats.push({
                kind: 'report',
                tag: 'report',
                role: side === 'party' ? 'party' : 'npc',
                speakerId: side,
                speakerName: label,
                roleLabel: `Round ${report.round}`,
                text: `${label}: ${tally}.`,
                detail: mine.map(action => `${action.name} ${outcomeOf(action.outcome).word.toLowerCase() || 'moves'}`).join(', '),
                roll: '',
                outcomeWord: '',
                fumble: false,
            });
        }
    } else {
        for (const action of report.actions) {
            const outcome = outcomeOf(action.outcome);
            const { what, roll, detail } = lineText(action);
            const isCallout = action.verb === 'GM Call-out' || Boolean(action.callout);
            beats.push({
                kind: 'report',
                tag: 'report',
                role: isCallout ? 'gm' : ((action.side || 'foe') === 'party' ? 'party' : 'npc'),
                speakerId: isCallout ? 'gm' : (action.actorId || action.side || 'foe'),
                speakerName: isCallout ? 'GM Call-out' : (action.name || 'Fighter'),
                roleLabel: isCallout ? 'GM Call-out' : `Round ${report.round}`,
                text: what,
                roll,
                outcomeWord: outcome.word,
                detail,
                fumble: Boolean(!isCallout && (action.fumble || outcome.key === 'fumble')),
                callout: isCallout,
            });
        }
    }
    if (report.mustShow?.length) {
        beats.push({
            kind: 'report',
            tag: 'report',
            role: 'gm',
            speakerId: 'gm',
            speakerName: `Round ${report.round}`,
            roleLabel: 'What happened',
            text: report.mustShow.join(' '),
            roll: '',
            outcomeWord: '',
            detail: '',
            fumble: false,
        });
    }
    return beats;
}
