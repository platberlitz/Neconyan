import { h } from '../ui.js';
import { calloutPlaque } from './callout.js';
import { chosenChoice, effectLines, outcomeKey, outcomeWord, skillLabel } from '../shared/labels.js';

export { calloutPlaque };

export function stamp(outcome) {
    const word = outcomeWord(outcome);
    if (!word) return null;
    return h('span', { class: 'bk-stamp', dataset: { bkOutcome: outcomeKey(outcome) }, text: word });
}

export function tray(turn, names = {}) {
    if (!turn || (!Number.isInteger(turn.roll) && !turn.callout)) return null;
    const lines = effectLines(turn.effects || [], names);
    const hasRoll = Number.isInteger(turn.roll);
    const skill = skillLabel(turn.skill || chosenChoice(turn)?.skill || '');
    const freeText = typeof turn.freeAction?.text === 'string' ? turn.freeAction.text.trim() : '';
    const dataset = { bkOutcome: outcomeKey(turn.outcome) };
    if (turn.callout) {
        dataset.bkCallout = 'true';
        dataset.bkCalloutLevel = String(Math.max(1, Math.min(3, Number(turn.callout.level) || 1)));
    }
    return h('section', { class: 'bk-tray bk-ruling', dataset, 'aria-label': 'Ruling' }, [
        hasRoll ? h('div', { class: 'bk-die', 'aria-hidden': 'true' }, [h('span', { text: String(turn.roll).padStart(2, '0') })]) : null,
        h('div', { class: 'bk-die-line' }, [
            freeText ? h('div', { class: 'bk-ruling-free-action' }, [
                h('span', { class: 'bk-free-action-badge', text: 'Your own move' }),
                ' ',
                h('span', { class: 'bk-free-action-text', 'data-i18n-ignore': 'true', text: freeText }),
            ]) : null,
            hasRoll ? h('span', { class: 'bk-ruling-check', text: `${skill} check, target ${turn.target}` }) : null,
            hasRoll ? h('span', { class: 'bk-ruling-roll', text: `Rolled ${turn.roll}` }) : null,
            lines.length ? h('ul', { class: 'bk-effects' }, lines.map(line => h('li', { text: line }))) : null,
            h('span', { class: 'bk-final', text: 'This result is final.' }),
        ].filter(Boolean)),
        stamp(turn.outcome),
        turn.callout ? calloutPlaque(turn.callout) : null,
    ].filter(Boolean));
}
