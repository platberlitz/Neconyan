import { h, icon } from '../ui.js';
import { oddsBandLabel, oddsFormula, oddsLine, riskLabel, riskPips, skillIcon, skillLabel, stakesLine } from '../shared/labels.js';

const ASSIST_NOTE = 'Uses one help from your Game Master';

export function seal(choice) {
    const pips = h('span', { class: 'bk-pips', 'aria-hidden': 'true' });
    const count = riskPips(choice.risk);
    for (let index = 0; index < 4; index += 1) {
        pips.append(h('span', { class: index < count ? 'is-on' : '' }));
    }
    return h('span', { class: 'bk-seal', dataset: { bkRisk: choice.risk || 'low' } }, [
        icon(choice.risk === 'deadly' ? 'fa-skull' : skillIcon(choice.skill)),
        pips,
    ]);
}

export function plaque(choice, { state = 'rest', onChoose } = {}) {
    const deadly = choice.risk === 'deadly';
    const assist = choice.kind === 'assist';
    const node = h('button', {
        type: 'button',
        class: 'bk-plaque',
        dataset: {
            bkRisk: choice.risk || 'low',
            bkState: state,
            bkKind: choice.kind || 'act',
            choiceId: choice.id,
            ...(choice.card?.type ? { bkCard: choice.card.type } : {}),
        },
        'aria-label': [choice.text, oddsLine(choice), stakesLine(choice), riskLabel(choice.risk), assist ? ASSIST_NOTE : ''].filter(Boolean).join('. '),
        disabled: state !== 'rest',
        onclick: () => onChoose?.(choice),
    }, [
        seal(choice),
        h('span', { class: 'bk-plaque-text', text: choice.text }),
        h('span', { class: 'bk-odds' }, [
            h('strong', { class: 'bk-odds-exact', text: oddsLine(choice) }),
            oddsFormula(choice) ? h('span', { class: 'bk-odds-band', text: oddsBandLabel(choice.chance) }) : null,
            oddsFormula(choice) ? h('span', { class: 'bk-odds-formula', text: oddsFormula(choice) }) : null,
            deadly ? h('span', { class: 'bk-deadly', text: 'Deadly' }) : null,
        ]),
        h('span', { class: 'bk-stakes', text: stakesLine(choice) }),
        assist ? h('span', { class: 'bk-assist-tag', text: ASSIST_NOTE }) : null,
        state === 'locked' ? h('span', { class: 'bk-locked', text: 'Locked' }) : null,
    ]);
    node.title = `${skillLabel(choice.skill)}: ${riskLabel(choice.risk)}`;
    return node;
}
