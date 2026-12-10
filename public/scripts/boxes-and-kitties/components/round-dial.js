import { h } from '../ui.js';
import { wedgePath } from './clocks.js';
import { isTurning, roundLine } from '../shared/battle-labels.js';

const SVG = 'http://www.w3.org/2000/svg';

// Section 8.20.1: the round drawn as a wedge dial; from the escalation round its edge is notched.
export function roundDial(battle) {
    const max = Math.max(1, Number(battle?.maxRounds) || 10);
    const round = Math.max(1, Math.min(max, Number(battle?.round) || 1));
    const from = Number(battle?.escalationFrom) || max + 1;
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', '0 0 40 40');
    svg.setAttribute('aria-hidden', 'true');
    for (let index = 0; index < max; index += 1) {
        const path = document.createElementNS(SVG, 'path');
        path.setAttribute('d', wedgePath(index, max));
        const state = index < round - 1 ? 'bk-wedge-on' : index === round - 1 ? 'bk-wedge-now' : 'bk-wedge-off';
        path.setAttribute('class', index + 1 >= from ? `${state} bk-wedge-late` : state);
        svg.append(path);
    }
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
