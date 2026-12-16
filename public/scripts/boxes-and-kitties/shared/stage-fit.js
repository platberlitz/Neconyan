/**
 * Head-fit placement for stage sprites. Every figure is scaled so its head
 * reaches the layout's head target, whatever the art shows below it, so a
 * full-body Game Master and a bust portrait read at the same head size.
 * Pure maths: no DOM, so it is unit tested and reused by Table Studio.
 */

const round = n => Math.round(n * 10) / 10;

/** Head boxes of the bundled Game Master art, as shares of the image. */
export const CORE_HEADS = Object.freeze({
    beau: Object.freeze({ top: 0.021, h: 0.141, cx: 0.561 }),
    bella: Object.freeze({ top: 0.021, h: 0.143, cx: 0.467 }),
    'mecha-kris': Object.freeze({ top: 0.026, h: 0.323, cx: 0.49 }),
});

export function coreHeadFor(url) {
    const m = /(?:core|asset)\/gm-(beau|bella|mecha-kris)-/.exec(String(url || ''));
    return m ? CORE_HEADS[m[1]] : null;
}

/**
 * Head share of the stage height, then the head centre across and the head
 * top down, as shares of the stage box. Each layout lists the solo spot, then
 * the two duo spots. The first list is desktop, the second phone.
 */
export const STAGE_SPOTS = Object.freeze({
    'phantom-stage': [[[0.36, 0.2, 0.2]], [[0.25, 0.38, 0.17]]],
    'cinema-dock': [[[0.38, 0.5, 0.04], [0.38, 0.3, 0.03], [0.38, 0.7, 0.06]], [[0.38, 0.5, 0.04], [0.38, 0.29, 0.03], [0.38, 0.73, 0.07]]],
    'standing-stage': [[[0.24, 0.5, 0.2], [0.23, 0.34, 0.2], [0.23, 0.68, 0.22]], [[0.2, 0.5, 0.2], [0.18, 0.31, 0.2], [0.18, 0.73, 0.23]]],
    'casebook-column': [[[0.23, 0.47, 0.18]], [[0.38, 0.5, 0.08]]],
    'pantheon-plaque': [[[0.25, 0.2, 0.1]], [[0.2, 0.6, 0.13]]],
    'classic-adv': [[[0.27, 0.5, 0.15], [0.27, 0.42, 0.15], [0.27, 0.8, 0.18]], [[0.21, 0.5, 0.15]]],
    'nvl-overlay': [[[0.28, 0.8, 0.18]], [[0.79, 0.5, 0.1]]],
    'storybook-folio': [[[0.43, 0.5, 0.06], [0.43, 0.29, 0.05], [0.43, 0.66, 0.1]], [[0.42, 0.5, 0.08], [0.42, 0.27, 0.06], [0.42, 0.72, 0.1]]],
    'tactical-minimal': [[[0.25, 0.22, 0.15]], [[0.46, 0.33, 0.12]]],
});

/** Where one figure stands: duo spots when two share the stage, else the solo spot. */
export function stageSpot(layout, phone, duo, index = 0, bias = 'left') {
    const spots = (STAGE_SPOTS[layout] || STAGE_SPOTS['classic-adv'])[phone ? 1 : 0];
    const two = duo && spots.length > 2;
    let [head, ax, ay] = two ? spots[1 + (index ? 1 : 0)] : spots[0];
    if (bias === 'right') ax = 1 - ax;
    else if (bias === 'centre' && !two) ax = 0.5;
    return { head, ax, ay };
}

/**
 * Scales the art so the head box is `target` pixels tall and places the head
 * top at (anchorX, anchorTop). When the art would end above `floor` it moves
 * down to meet it, so a bust never floats over the dialogue box.
 */
export function computeHeadFit({ naturalWidth, naturalHeight, head, target, anchorX, anchorTop, floor }) {
    const nw = Number(naturalWidth) || 0;
    const nh = Number(naturalHeight) || 0;
    if (!nw || !nh || !head || !(target > 0)) return null;
    const scale = target / Math.max(1, head.h * nh);
    const height = nh * scale;
    let top = anchorTop - head.top * nh * scale;
    if (Number.isFinite(floor) && top + height < floor) top = floor - height;
    return { scale: Math.round(scale * 1000) / 1000, width: round(nw * scale), height: round(height), left: round(anchorX - head.cx * nw * scale), top: round(top) };
}

/** A framed standee card for opaque square art: the face sits near the top. */
export function cardFit({ target, anchorX, anchorTop }) {
    const width = target * 1.5;
    const height = target * 1.65;
    return { width: round(width), height: round(height), left: round(anchorX - width / 2), top: round(anchorTop - height * 0.1) };
}

/**
 * Guesses the head box of cut-out art from its row widths, each row `[left,
 * right]` as shares of the width or null when empty. The head runs from the
 * top to the narrowest row before the shoulders spread.
 */
export function estimateHeadBox(rows, naturalWidth = 1, naturalHeight = 1) {
    const list = Array.isArray(rows) ? rows : [];
    const top = list.findIndex(Boolean);
    if (top < 0) return null;
    let bottom = list.length - 1;
    while (!list[bottom]) bottom -= 1;
    const rowH = naturalHeight / list.length;
    const widthAt = i => list[i] ? (list[i][1] - list[i][0]) * naturalWidth : 0;
    const peakEnd = top + Math.max(1, Math.round((bottom - top + 1) * 0.12));
    let peak = top;
    for (let i = top; i < peakEnd; i += 1) if (widthAt(i) > widthAt(peak)) peak = i;
    const peakW = widthAt(peak);
    let neck = peak;
    for (let i = peak + 1; i <= bottom && widthAt(i) > 0 && widthAt(i) <= 1.45 * peakW; i += 1) {
        if (widthAt(i) < widthAt(neck)) neck = i;
    }
    const height = Math.min(Math.max(neck - top, 1) * rowH, 1.32 * peakW);
    let sum = 0;
    let n = 0;
    for (let i = top; i <= neck; i += 1) {
        if (list[i]) { sum += (list[i][0] + list[i][1]) / 2; n += 1; }
    }
    return { top: top / list.length, h: height / naturalHeight, cx: n ? sum / n : 0.5 };
}

/** A head box set with 'Frame the face': percentages of the image. */
export function manualHeadBox(focus) {
    const t = Number(focus?.headTop);
    const h = Number(focus?.headH);
    if (!Number.isFinite(t) || !(h > 0)) return null;
    const x = Number(focus?.x);
    return { top: t / 100, h: h / 100, cx: Number.isFinite(x) ? x / 100 : 0.5 };
}
