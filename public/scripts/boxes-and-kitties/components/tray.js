import { h } from '../ui.js';
import { calloutPlaque } from './callout.js';
import { chosenChoice, effectLines, outcomeKey, outcomeWord, skillLabel } from '../shared/labels.js';

export { calloutPlaque };

let openTurn = 0;
let closedTurn = '';
let drawCard = null;

export const setRollCard = fn => { drawCard = fn; };

export function stamp(outcome) {
    const word = outcomeWord(outcome);
    if (!word) return null;
    return h('span', { class: 'bk-stamp', dataset: { bkOutcome: outcomeKey(outcome) }, text: word });
}

export function tray(turn, names = {}, { open = false, kittyless = false } = {}) {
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
    const sum = [
        hasRoll ? h('span', { class: 'bk-die', 'aria-hidden': 'true' }, [h('span', { text: String(turn.roll).padStart(2, '0') })]) : null,
        hasRoll && skill ? h('span', { class: 'bk-roll-skill', text: skill }) : null,
        hasRoll ? h('span', { class: 'bk-roll-target', text: String(turn.target ?? '') }) : null,
        stamp(turn.outcome),
        lines.length ? h('span', { class: 'bk-roll-fx' }, lines.map(line => h('span', { text: line }))) : null,
    ].filter(Boolean);
    const key = `${turn.n}:${turn.roll}`;
    const strip = h('details', {
        class: 'bk-roll-strip',
        // One closed by hand stays closed when the page is drawn again.
        open: open || (closedTurn !== key && (!hasRoll || openTurn === turn.n || turn.cardOpen === true)),
        ontoggle: () => {
            if (open) return;
            openTurn = strip.open ? turn.n : 0;
            closedTurn = strip.open ? '' : key;
        },
    }, [
        h('summary', { class: 'bk-roll-sum' }, sum.length ? sum : [h('span', { text: 'Ruling' })]),
        h('div', { class: 'bk-die-line' }, [
            freeText ? h('div', { class: 'bk-ruling-free-action' }, [
                h('span', { class: 'bk-free-action-badge', text: 'Your own move' }),
                ' ',
                h('span', { class: 'bk-free-action-text', 'data-i18n-ignore': 'true', text: freeText }),
            ]) : null,
            hasRoll ? h('span', { class: 'bk-ruling-check', text: `${skill} check, target ${turn.target}` }) : null,
            hasRoll && drawCard ? drawCard(turn.check, turn.outcome, { kittyless, items: names }) : null,
            hasRoll ? h('span', { class: 'bk-ruling-roll', text: `Rolled ${turn.roll}` }) : null,
            lines.length ? h('ul', { class: 'bk-effects' }, lines.map(line => h('li', { text: line }))) : null,
            h('span', { class: 'bk-final', text: 'This result is final.' }),
        ].filter(Boolean)),
    ]);
    return h('section', { class: 'bk-tray bk-ruling', dataset, 'aria-label': 'Ruling' }, [
        strip,
        turn.callout ? calloutPlaque(turn.callout) : null,
    ].filter(Boolean));
}
