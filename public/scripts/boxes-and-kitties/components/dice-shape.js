/* The cat-eared ten-sided die, shared by the grand roll and the still roll card. */
const SVG = 'http://www.w3.org/2000/svg';

function svg(tag, attrs, children = []) {
    const node = document.createElementNS(SVG, tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    node.append(...children);
    return node;
}

const edge = points => svg('polyline', { class: 'bk-dt-edge', points });
const ear = points => svg('polygon', { class: 'bk-dt-ear', points });

export function dieShape() {
    return svg('svg', { class: 'bk-dt-shape', viewBox: '0 0 100 100', 'aria-hidden': 'true' }, [
        svg('polygon', { class: 'bk-dt-body', points: '5,38 14,7 38,23 50,19 62,23 86,7 95,38 88,66 50,97 12,66' }),
        ear('18,16 22,31 32,25'),
        ear('82,16 78,31 68,25'),
        edge('5,38 24,44 50,27 76,44 95,38'),
        edge('12,66 24,44 50,70 76,44 88,66'),
        edge('50,19 50,27'),
        edge('50,70 50,97'),
    ]);
}
