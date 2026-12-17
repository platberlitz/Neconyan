import { clockLine } from '../shared/core-labels.js';
import { h } from '../ui.js';

const SVG = 'http://www.w3.org/2000/svg';

export function wedgePath(index, count) {
    const start = (index / count) * Math.PI * 2 - Math.PI / 2;
    const end = ((index + 1) / count) * Math.PI * 2 - Math.PI / 2;
    const gap = count > 1 ? 0.04 : 0;
    const x1 = 20 + 18 * Math.cos(start + gap);
    const y1 = 20 + 18 * Math.sin(start + gap);
    const x2 = 20 + 18 * Math.cos(end - gap);
    const y2 = 20 + 18 * Math.sin(end - gap);
    const large = end - start > Math.PI ? 1 : 0;
    return `M20 20 L${x1.toFixed(2)} ${y1.toFixed(2)} A18 18 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z`;
}

export function wedges(max, cls) {
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', '0 0 40 40');
    svg.setAttribute('aria-hidden', 'true');
    for (let index = 0; index < max; index += 1) {
        const path = document.createElementNS(SVG, 'path');
        path.setAttribute('d', wedgePath(index, max));
        path.setAttribute('class', cls(index));
        svg.append(path);
    }
    return svg;
}

export function clock(label, value, kind) {
    const max = Math.max(1, Number(value?.max) || 1);
    const now = Math.max(0, Math.min(max, Number(value?.now) || 0));
    const svg = wedges(max, index => index < now ? 'bk-wedge-on' : 'bk-wedge-off');
    const line = clockLine(label, { now, max });
    return h('div', { class: 'bk-clock', dataset: { bkClock: kind }, role: 'img', 'aria-label': line }, [
        svg,
        h('span', { class: 'bk-clock-label', text: line }),
    ]);
}
