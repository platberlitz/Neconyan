import { h } from '../ui.js';
import { STANCE_CHOICES } from '../shared/core-labels.js';

// Section 14.11.5: a stance is picked between rounds and travels with the next move.
export function stancePicker(actor, picked, onStance) {
    const current = picked || actor.stance || 'balanced';
    return h('div', { class: 'bk-stances', role: 'group', 'aria-label': `${actor.name}'s stance` }, STANCE_CHOICES.map(choice => h('button', {
        type: 'button',
        class: 'bk-stance',
        title: choice.note,
        'aria-pressed': String(choice.id === current),
        dataset: { stance: choice.id, memberId: actor.id },
        onclick: () => onStance(actor.id, choice.id),
    }, [h('span', { text: choice.label })])));
}

// A labelled bar with its numbers, drawn like the campaign sheet's vitals.
export function vitalBar(label, now, max, kind, { numbers = true } = {}) {
    const top = Math.max(1, Number(max) || 1);
    const value = Math.max(0, Math.min(top, Number(now) || 0));
    return h('div', { class: 'bk-vital', dataset: { bkVital: kind } }, [
        h('div', { class: 'bk-vital-head' }, [
            h('span', { text: label }),
            numbers ? h('strong', { class: 'bk-num', text: `${value} / ${top}` }) : null,
        ]),
        h('div', {
            class: 'bk-bar',
            role: 'meter',
            'aria-label': label,
            'aria-valuemin': '0',
            'aria-valuemax': String(top),
            'aria-valuenow': String(value),
        }, [h('span', { style: `--bk-fill: ${Math.round((value / top) * 100)}%` })]),
    ]);
}
