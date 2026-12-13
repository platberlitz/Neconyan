import { h, icon } from '../ui.js';
import { calloutLevelLabel, chosenChoice, effectLines, outcomeKey, outcomeWord, skillLabel } from '../shared/labels.js';

export function stamp(outcome) {
    const word = outcomeWord(outcome);
    if (!word) return null;
    return h('span', { class: 'bk-stamp', dataset: { bkOutcome: outcomeKey(outcome) }, text: word });
}

export function calloutPlaque(callout) {
    if (!callout || typeof callout !== 'object') return null;
    const level = Math.max(1, Math.min(3, Number(callout.level) || 1));
    const hook = typeof callout.gmLine === 'string' && callout.gmLine.trim()
        ? callout.gmLine.trim()
        : (typeof callout.inCharacterHook === 'string' ? callout.inCharacterHook.trim() : '');
    const reason = typeof callout.reason === 'string' ? callout.reason.trim() : '';
    return h('div', {
        class: 'bk-callout-plaque',
        role: 'region',
        'aria-label': 'GM Call-out',
        dataset: { bkCalloutLevel: String(level) },
    }, [
        h('div', { class: 'bk-callout-head' }, [
            icon('fa-scale-balanced'),
            h('span', { class: 'bk-callout-badge', text: 'GM Call-out' }),
            h('span', { class: 'bk-callout-level', text: calloutLevelLabel(level) }),
            callout.lethalAllowed ? h('span', { class: 'bk-callout-lethal', text: 'Lethal in this fight' }) : null,
        ].filter(Boolean)),
        hook ? h('p', { class: 'bk-callout-hook', 'data-i18n-ignore': 'true', text: hook }) : null,
        reason ? h('p', { class: 'bk-callout-reason', 'data-i18n-ignore': 'true', text: reason }) : null,
    ].filter(Boolean));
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
