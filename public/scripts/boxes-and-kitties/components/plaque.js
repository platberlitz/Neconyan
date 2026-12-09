import { h, icon } from '../ui.js';
import { oddsLine, riskLabel, riskPips, skillIcon, skillLabel, stakesLine } from '../shared/labels.js';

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
    const node = h('button', {
        type: 'button',
        class: 'bk-plaque',
        dataset: { bkRisk: choice.risk || 'low', bkState: state, choiceId: choice.id },
        'aria-label': [choice.text, oddsLine(choice), stakesLine(choice), riskLabel(choice.risk)].join('. '),
        disabled: state !== 'rest',
        onclick: () => onChoose?.(choice),
    }, [
        seal(choice),
        h('span', { class: 'bk-plaque-text', text: choice.text }),
        h('span', { class: 'bk-odds' }, [
            h('strong', { text: oddsLine(choice) }),
            deadly ? h('span', { class: 'bk-deadly', text: 'Deadly' }) : null,
        ]),
        h('span', { class: 'bk-stakes', text: stakesLine(choice) }),
        state === 'locked' ? h('span', { class: 'bk-locked', text: 'Locked' }) : null,
    ]);
    node.title = `${skillLabel(choice.skill)}: ${riskLabel(choice.risk)}`;
    return node;
}
