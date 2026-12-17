import { h } from '../ui.js';
import { wedges } from './clocks.js';
import { isTurning, roundLine } from '../shared/battle-labels.js';

// From the escalation round the dial edge is notched.
export function roundDial(battle) {
    const max = Math.max(1, Number(battle?.maxRounds) || 10);
    const round = Math.max(1, Math.min(max, Number(battle?.round) || 1));
    const from = Number(battle?.escalationFrom) || max + 1;
    const svg = wedges(max, index => {
        const state = index < round - 1 ? 'bk-wedge-on' : index === round - 1 ? 'bk-wedge-now' : 'bk-wedge-off';
        return index + 1 >= from ? `${state} bk-wedge-late` : state;
    });
    const turning = isTurning(battle);
    const line = roundLine(battle);
    return h('div', {
        class: 'bk-round-dial',
        role: 'img',
        'aria-label': turning ? `${line}. The fight is turning.` : line,
        dataset: { bkTurning: String(turning) },
    }, [
        svg,
        h('span', { class: 'bk-round-text' }, [
            h('strong', { text: line }),
            turning
                ? h('span', { class: 'bk-round-warning', text: 'The fight is turning' })
                : battle?.escalatesNext ? h('span', { class: 'bk-quiet', text: 'It turns next round' }) : null,
        ]),
    ]);
}
