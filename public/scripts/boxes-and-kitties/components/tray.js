import { h } from '../ui.js';
import { chosenChoice, effectLines, outcomeKey, outcomeWord, skillLabel } from '../shared/labels.js';

export function stamp(outcome) {
    return h('span', { class: 'bk-stamp', dataset: { bkOutcome: outcomeKey(outcome) }, text: outcomeWord(outcome) });
}

export function tray(turn, names = {}) {
    if (!turn || !Number.isInteger(turn.roll)) return null;
    const lines = effectLines(turn.effects || [], names);
    return h('section', { class: 'bk-tray bk-ruling', dataset: { bkOutcome: outcomeKey(turn.outcome) }, 'aria-label': 'Ruling' }, [
        h('div', { class: 'bk-die', 'aria-hidden': 'true' }, [h('span', { text: String(turn.roll).padStart(2, '0') })]),
        h('div', { class: 'bk-die-line' }, [
            h('span', { class: 'bk-ruling-check', text: `${skillLabel(turn.skill || chosenChoice(turn)?.skill || '')} check, target ${turn.target}` }),
            h('span', { class: 'bk-ruling-roll', text: `Rolled ${turn.roll}` }),
            lines.length ? h('ul', { class: 'bk-effects' }, lines.map(line => h('li', { text: line }))) : null,
            h('span', { class: 'bk-final', text: 'This result is final.' }),
        ]),
        stamp(turn.outcome),
    ]);
}
