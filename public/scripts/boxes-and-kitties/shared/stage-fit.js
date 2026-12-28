/** Head-fit maths, no DOM. */

const round = n => Math.round(n * 10) / 10;
const clamp = (n, lo, hi) => Math.min(Math.max(n, lo), hi);

/** Head boxes and opaque bounds of the bundled art, as shares of the image; `chin` is where a face ends when that is below its box. */
export const CORE_HEADS = Object.freeze({
    beau: { top: 0.021, h: 0.141, cx: 0.561, bounds: { minX: 0.184, maxX: 0.887, minY: 0.021, maxY: 1 } },
    bella: { top: 0.021, h: 0.143, cx: 0.467, bounds: { minX: 0.279, maxX: 0.719, minY: 0.021, maxY: 1 } },
    'mecha-kris': { top: 0.021, h: 0.1875, chin: 1.08, cx: 0.519, bounds: { minX: 0.18, maxX: 0.818, minY: 0.021, maxY: 1 } },
});

/** Classic art only; a genre outfit never borrows it. */
export function coreHeadFor(url) {
    const m = /(?:^|\/)(?:core|asset)\/gm-(beau|bella|mecha-kris)-(?:combat-(?:ready|struck)|[a-z]+)(?:\.webp)?(?:$|[?#])/.exec(String(url || ''));
    return m ? CORE_HEADS[m[1]] : null;
}

const EXPRESSION = /-(?:neutral|pleased|smug|flustered|worried|shocked|wince|grim|laughing|thinking|proud|mourning|combat-(?:ready|struck)|approval|nervousness|disapproval)(?:\.webp)?$/;

/** One key per character outfit, so every face and both combat poses share a head box. */
export function outfitKey(url) {
    return String(url || '').replace(/[?#].*$/, '').replace(EXPRESSION, '');
}

/** [head share, head centre x, head top y] of the stage: solo, then duo spots; desktop, then phone. */
export const STAGE_SPOTS = Object.freeze({
    'phantom-stage': [[[0.36, 0.2, 0.2]], [[0.17, 0.38, 0.17]]],
    'cinema-dock': [[[0.38, 0.5, 0.1], [0.38, 0.3, 0.1], [0.38, 0.7, 0.11]], [[0.3, 0.5, 0.1], [0.3, 0.29, 0.1], [0.3, 0.73, 0.11]]],
    'standing-stage': [[[0.24, 0.5, 0.2], [0.23, 0.34, 0.2], [0.23, 0.68, 0.22]], [[0.16, 0.5, 0.2], [0.15, 0.31, 0.2], [0.15, 0.73, 0.23]]],
    'casebook-column': [[[0.23, 0.47, 0.18]], [[0.38, 0.5, 0.08]]],
    'pantheon-plaque': [[[0.25, 0.2, 0.1]], [[0.16, 0.6, 0.13]]],
    'classic-adv': [[[0.27, 0.5, 0.15], [0.27, 0.42, 0.15], [0.27, 0.8, 0.18]], [[0.17, 0.5, 0.15], [0.16, 0.3, 0.15], [0.16, 0.72, 0.18]]],
    'nvl-overlay': [[[0.28, 0.8, 0.18]], [[0.79, 0.5, 0.1]]],
    'storybook-folio': [[[0.43, 0.5, 0.06], [0.43, 0.29, 0.13], [0.43, 0.66, 0.1]], [[0.31, 0.5, 0.08], [0.31, 0.27, 0.13], [0.31, 0.72, 0.1]]],
    'tactical-minimal': [[[0.25, 0.22, 0.15]], [[0.38, 0.33, 0.12]]],
});

const spotsOf = (layout, phone) => (STAGE_SPOTS[layout] || STAGE_SPOTS['classic-adv'])[phone ? 1 : 0];

export function stageSpot(layout, phone, duo, index = 0, bias = 'left') {
    const spots = spotsOf(layout, phone);
    const two = duo && spots.length > 2;
    let [head, ax, ay] = spots[two ? 1 + (index ? 1 : 0) : 0];
    if (bias === 'right') ax = 1 - ax;
    else if (bias === 'centre' && !two) ax = 0.5;
    return { head, ax, ay };
}

/** Head centres of two people where a layout has one spot. NVL Overlay's page leaves room for one. */
const standsApart = (layout, phone, duo) => Boolean(duo) && spotsOf(layout, phone).length < 3 && layout !== 'nvl-overlay';
const apartAt = (layout, phone, index) => (!phone && layout === 'casebook-column' ? [0.2, 0.8] : [0.27, 0.75])[index ? 1 : 0];

/** Worst-case dialogue box top, never the live box, so text cannot move a figure. */
export function dockReference(layout, phone, stageH) {
    if (phone && ['phantom-stage', 'standing-stage', 'pantheon-plaque', 'classic-adv'].includes(layout)) return stageH - Math.min(0.48 * stageH, 384);
    if (!phone && ['standing-stage', 'classic-adv'].includes(layout)) return stageH - Math.min(0.4 * stageH, 300);
    return stageH;
}

/** Where feet stand: under the shortest dialogue box, else the stage foot. */
export function floorReference(layout, phone, stageH) {
    return dockReference(layout, phone, stageH) < stageH ? stageH - Math.min(0.2 * stageH, 160) : stageH;
}

/** Head box from opaque rows; `bust`: a chest-up crop cut by the image foot. */
export function estimateHeadBox(rows, naturalWidth = 1, naturalHeight = 1) {
    const list = Array.isArray(rows) ? rows : [];
    const top = list.findIndex(Boolean);
    if (top < 0) return null;
    let bottom = list.length - 1;
    while (!list[bottom]) bottom -= 1;
    const rowH = naturalHeight / list.length;
    const figH = (bottom - top + 1) * rowH;
    const widthAt = i => list[i] ? (list[i][1] - list[i][0]) * naturalWidth : 0;
    const upper = [];
    for (let i = top; i <= top + (bottom - top) / 2; i += 1) upper.push(widthAt(i));
    upper.sort((a, b) => a - b);
    const prior = 0.5 * upper[Math.floor(upper.length * 0.75)];
    let peak = top;
    for (let i = top; i < top + Math.max(1, Math.round((bottom - top + 1) * 0.12)); i += 1) if (widthAt(i) > widthAt(peak)) peak = i;
    let neck = peak;
    let shoulder = peak + 1;
    for (; shoulder <= bottom && widthAt(shoulder) > 0 && widthAt(shoulder) <= 1.45 * widthAt(peak); shoulder += 1) if (widthAt(shoulder) < widthAt(neck)) neck = shoulder;
    const guess = Math.max(neck - top, 1) * rowH;
    const height = clamp(guess >= 0.6 * prior && guess <= 1.6 * prior ? guess : prior, figH / 8.5, 0.7 * figH);
    let sum = 0;
    let n = 0;
    for (let i = top; i < top + Math.max(1, Math.round(height / rowH)); i += 1) if (list[i]) { sum += list[i][0] + list[i][1]; n += 2; }
    const box = { top: top / list.length, h: height / naturalHeight, cx: n ? sum / n : 0.5, guess: true };
    const widest = Math.max(...list.map((_, i) => widthAt(i)));
    if (bottom === list.length - 1 && shoulder <= bottom && (shoulder - top) * rowH > 0.27 * figH && figH >= widest && widthAt(bottom) >= 0.75 * widest) box.bust = true;
    // The first rows are head alone, before any shoulder; a face is a little longer than it is wide.
    const skull = Math.max(...list.slice(top, top + Math.max(1, Math.round((bottom - top + 1) * 0.08))).map((_, i) => widthAt(top + i)));
    if (!box.bust) box.chin = clamp(1.15 * skull / height, 0.5, 1.25);
    return box;
}

export function manualHeadBox(focus) {
    const t = Number(focus?.headTop);
    const h = Number(focus?.headH);
    if (!Number.isFinite(t) || !(h > 0)) return null;
    const x = Number(focus?.x);
    return { top: t / 100, h: h / 100, cx: Number.isFinite(x) ? x / 100 : 0.5 };
}

const FULL = { minX: 0, maxX: 1, minY: 0, maxY: 1 };

/** The guarded fit; opaque art or no head box gives a standee. `own`: the stage is its own column. Busts keep a figure's head size; feet reach `floor`, heads clear `plate`. `grow` is the player's own size on top of all that. */
export function safeStageFit({ nw, nh, head, bounds, target, anchorX, anchorTop, stageW, stageH, dockRef, phone, duo, side = 0, crop = false, own = false, apart = false, floor = 0, plate = null, grow = 1 }) {
    const maxW = own ? (duo ? 0.52 : 0.96) : phone ? (duo ? 0.52 : 0.86) : (duo ? 0.4 : 0.5);
    const room = Math.max(1, (Number.isFinite(dockRef) ? dockRef : stageH) - anchorTop);
    const [lo, hi] = duo ? (side ? [0.45, 0.98] : [0.02, 0.55]) : [0.02, 0.98];
    const place = (left, from, to) => {
        const a = lo * stageW - from;
        const b = hi * stageW - to;
        return clamp(left, Math.min(a, b), Math.max(a, b));
    };
    const ok = [nw, nh, target, stageW, stageH, anchorX, anchorTop].every(Number.isFinite) && nw > 0 && nh > 0 && target > 0 && stageW > 0 && stageH > 0;
    const b = bounds || FULL;
    const figW = Math.max(0.05, b.maxX - b.minX) * nw;
    const figH = Math.max(0.05, b.maxY - b.minY) * nh;
    const fine = ok && bounds !== null && head && [head.top, head.h, head.cx].every(Number.isFinite) && head.h > 0;
    const headPx = fine ? clamp(head.h * nh, figH / 8.5, figH * 0.7) : 0;
    const span = own ? Math.min(figW, 2.8 * headPx) : figW;
    const res = Math.max(phone ? 1 : 1.5, 0.3 * stageH / figH);
    // An estimated head may stop at the nose, so a round frame leaves it more room.
    let scale = !fine ? 0 : crop ? Math.min(target * (head.guess ? 0.8 : 1) / headPx, res) : Math.min(target / headPx, maxW * stageW / span, res, (room - 12) / headPx, room / (0.3 * figH));
    if (fine && head.bust && !crop) scale = Math.min(scale, 1.25 * Math.min(target, maxW * stageW / (own ? 2.8 : 3.32), room - 12, room / 2.08) / headPx);
    // Most drawings already stand at a limit above, so the chosen size comes after them; only the room still holds it.
    if (fine && grow !== 1) scale = grow < 1 ? scale * grow : Math.max(scale, Math.min(scale * grow, (room - 12) / headPx, room / (0.25 * figH)));
    if (scale > 0 && Number.isFinite(scale)) {
        const x = head.cx * nw * scale;
        const y = nh * scale;
        const left = crop || apart ? anchorX - x : own ? place(anchorX - x, x - span * scale / 2, x + span * scale / 2) : place(anchorX - x, b.minX * nw * scale, b.maxX * nw * scale);
        let top = anchorTop - head.top * y;
        if (!crop) {
            const hw = 0.45 * headPx * scale;
            const drop = Math.max(floor - top - b.maxY * y, plate && left + x + hw > plate.left && left + x - hw < plate.right ? plate.bottom + 6 - top - Math.min(head.top, b.minY) * y : 0);
            top += clamp(drop, 0, Math.min(room - 12 - headPx * scale, room - 0.3 * figH * scale - (b.minY - head.top) * y));
        }
        return { cutout: true, scale: Math.round(scale * 1000) / 1000, width: round(nw * scale), height: round(y), left: round(left), top: round(top), head: round(headPx * scale) };
    }
    const w = ok ? Math.max(1, Math.min(Math.min(target * 1.5, maxW * stageW) * grow, (room - 12) / 0.44)) : 0;
    return w ? { cutout: false, scale: 0, width: round(w), height: round(w * 1.1), left: round(place(anchorX - w / 2, 0, w)), top: round(anchorTop - w * 0.11) } : null;
}

/** Where a face belongs, for a picture or for the initials of somebody without one. */
export function faceSpot({ layout, phone, duo, index = 0, bias = 'left' }) {
    const two = Boolean(duo) && spotsOf(layout, phone).length > 2;
    const spot = stageSpot(layout, phone, two, index, bias);
    const apart = standsApart(layout, phone, duo);
    if (apart) spot.ax = bias === 'right' ? 1 - apartAt(layout, phone, index) : apartAt(layout, phone, index);
    // The page of NVL Overlay covers the left of a wide stage, so a face stands beside it.
    const besidePage = !phone && layout === 'nvl-overlay';
    if (besidePage) spot.ax = 0.8;
    return { spot, two, apart: apart || besidePage };
}

export function fitFigure({ layout, phone, duo, index = 0, bias = 'left', size = 1, stageW, stageH, ...art }) {
    const { spot, two, apart } = faceSpot({ layout, phone, duo, index, bias });
    return safeStageFit({ ...art, target: spot.head * stageH * size, anchorX: spot.ax * stageW, anchorTop: spot.ay * stageH, stageW, stageH, dockRef: dockReference(layout, phone, stageH), floor: floorReference(layout, phone, stageH), phone, duo: two, side: spot.ax > 0.5 ? 1 : 0, crop: phone && layout === 'nvl-overlay', apart, own: !phone && (layout === 'casebook-column' || layout === 'tactical-minimal') });
}

/** Two figures on a pair layout share one head size: the smaller one either can reach, so the other only shrinks. */
export function fitPair(figures) {
    const fits = figures.map(figure => fitFigure(figure));
    if (fits.length !== 2 || !figures.every((f, i) => f.duo && spotsOf(f.layout, f.phone).length > 2 && fits[i]?.head > 0)) return fits;
    const pair = Math.min(...fits.map(fit => fit.head));
    return fits.map((fit, i) => {
        if (fit.head <= pair) return { ...fit, pair };
        const figure = figures[i];
        const { layout, phone, stageH, index, head } = figure;
        const shrunk = fitFigure({ ...figure, size: pair / (figure.grow ?? 1) / (stageSpot(layout, phone, true, index).head * stageH) });
        // A smaller figure drops to the floor, or its face stops where the lone face sat.
        const face = dockReference(layout, phone, stageH) < stageH ? round(fit.top + fit.head - pair + head.top * (fit.height - shrunk.height)) : Infinity;
        return { ...shrunk, top: Math.min(shrunk.top, face), pair };
    });
}

/** How far a figure moves up so its face ends above a box laid over the stage: not at all when it is clear, never past the stage's top. */
export function faceLift({ x, top, height }, box, stageH) {
    if (!box || box.top >= stageH || box.top >= top + height || box.bottom <= top) return 0;
    if (box.left >= x + height * 0.45 || box.right <= x - height * 0.45) return 0;
    return Math.round(clamp(top + height + 6 - box.top, 0, Math.max(top, 0)));
}
