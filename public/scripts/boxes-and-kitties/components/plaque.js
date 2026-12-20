import { h, icon } from '../ui.js';
import { oddsBandLabel, oddsFormula, oddsLine, riskLabel, riskPips, skillIcon, skillLabel, stakesLine } from '../shared/labels.js';

const ASSIST_NOTE = 'Uses one help from your Game Master';

export function seal(choice) {
    const pips = h('span', { class: 'bk-pips', 'aria-hidden': 'true' });
    const count = riskPips(choice.risk);
    for (let i = 0; i < 4; i += 1) pips.append(h('span', { class: i < count ? 'is-on' : '' }));
    return h('span', { class: 'bk-seal', dataset: { bkRisk: choice.risk || 'low' } }, [
        icon(choice.risk === 'deadly' ? 'fa-skull' : skillIcon(choice.skill)), pips,
    ]);
}

export function plaque(choice, { state = 'rest', onChoose } = {}) {
    const deadly = choice.risk === 'deadly', assist = choice.kind === 'assist', formula = oddsFormula(choice), stakes = stakesLine(choice);
    const node = h('button', {
        type: 'button', class: 'bk-plaque',
        dataset: { bkRisk: choice.risk || 'low', bkState: state, bkKind: choice.kind || 'act', choiceId: choice.id, ...(choice.card?.type ? { bkCard: choice.card.type } : {}), ...(choice.lead ? { bkLead: choice.lead.route } : {}) },
        'aria-label': [choice.lead ? 'Lead' : '', choice.text, oddsLine(choice), stakes, riskLabel(choice.risk), assist ? ASSIST_NOTE : ''].filter(Boolean).join('. '),
        disabled: state !== 'rest', onclick: () => onChoose?.(choice),
    }, [
        seal(choice),
        h('span', { class: 'bk-plaque-text', text: choice.text }),
        // Locked shares the odds cell, so it replaces the odds rather than printing over them.
        state === 'locked' ? h('span', { class: 'bk-locked', text: 'Locked' }) : h('span', { class: 'bk-odds' }, [
            h('strong', { class: 'bk-odds-exact', text: oddsLine(choice) }),
            formula ? h('span', { class: 'bk-odds-band', text: oddsBandLabel(choice.chance) }) : null,
            formula ? h('span', { class: 'bk-odds-formula', text: formula }) : null,
            deadly ? h('span', { class: 'bk-deadly', text: 'Deadly' }) : null,
        ]),
        h('span', { class: 'bk-plaque-meta' }, [
            choice.lead ? h('span', { class: 'bk-lead-tag' }, [icon('fa-key'), h('span', { text: 'Lead' })]) : null,
            stakes ? h('span', { class: 'bk-stakes', text: stakes }) : null,
            assist ? h('span', { class: 'bk-assist-tag', text: ASSIST_NOTE }) : null,
        ]),
    ]);
    node.title = `${skillLabel(choice.skill)}: ${riskLabel(choice.risk)}`;
    return node;
}
