const pct = (v, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, Math.round(v)));
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function windowFocal(nw, nh, bw, bh, b) {
    const boxRatio = Math.max(1, bh) / Math.max(1, bw);
    const taller = nh / nw > boxRatio;
    const winW = taller ? nw : nh / boxRatio;
    const winH = taller ? nw * boxRatio : nh;
    const opW = Math.max(1, (b.maxX - b.minX) * nw);
    const opH = Math.max(1, (b.maxY - b.minY) * nh);
    let y = 50;
    if (taller && nh - winH > 1) {
        const top = opH < winH
            ? (((b.minY + b.maxY) / 2) * nh) - (winH / 2)
            : (b.minY * nh) - (0.06 * winH);
        y = (clamp(top, 0, nh - winH) / (nh - winH)) * 100;
    }
    let x = clamp(b.upperX * 100, 25, 75);
    if (!taller && nw - winW > 1) {
        const left = (b.upperX * nw) - (winW / 2);
        x = (clamp(left, 0, nw - winW) / (nw - winW)) * 100;
    }
    const zoom = opW < winW * 0.55 && opH < winH * 0.55
        ? clamp(0.8 * Math.min(winW / opW, winH / opH), 1, 2)
        : 1;
    return { x: pct(x), y: pct(y), zoom: Math.round(zoom * 100) / 100 };
}

// Head and shoulders of a standing sprite: the top 30% of its opaque height fills the box.
function faceFocal(nw, nh, bw, bh, b) {
    const boxRatio = Math.max(1, bh) / Math.max(1, bw);
    const winW = Math.min(nw, nh / boxRatio);
    const winH = winW * boxRatio;
    const zoom = clamp(winH / (0.3 * (b.maxY - b.minY) * nh), 1, 3);
    const at = (target, full, win) => (full - win / zoom > 1 ? clamp(target / (full - win / zoom), 0, 1) * 100 : 50);
    return {
        x: pct(at((b.upperX * nw) - (winW / zoom / 2), nw, winW)),
        y: pct(at((b.minY * nh) - (0.012 * winH / zoom), nh, winH)),
        zoom: Math.round(zoom * 100) / 100,
        framing: 'face',
    };
}

function validBounds(b) {
    if (!b) return null;
    const n = ['minX', 'minY', 'maxX', 'maxY'].map(k => Number(b[k]));
    const minX = Number.isFinite(n[0]) ? n[0] : 0;
    const maxX = Number.isFinite(n[2]) ? n[2] : 1;
    const minY = Number.isFinite(n[1]) ? n[1] : 0;
    const maxY = Number.isFinite(n[3]) ? n[3] : 1;
    if (maxY <= minY || maxX <= minX) return null;
    const upperX = Number.isFinite(Number(b.upperX)) ? Number(b.upperX) : (minX + maxX) / 2;
    return { minX, minY, maxX, maxY, upperX };
}

export function computeBustFraming({ naturalWidth: nw = 0, naturalHeight: nh = 0, boxWidth: bw = 128, boxHeight: bh = 96, bounds = null, baseFocal = null, scanFailed = false } = {}) {
    const fx = Number.isFinite(Number(baseFocal?.x)) ? Number(baseFocal.x) : 50;
    const fy = Number.isFinite(Number(baseFocal?.y)) ? Number(baseFocal.y) : 20;
    const fb = baseFocal?.framing || 'standing';
    if (!nw || !nh) return { x: fx, y: fy, framing: fb, zoom: 1 };
    const ratio = nh / nw;
    const b = validBounds(bounds);
    if (!b) {
        if (baseFocal?.face && ratio > 1.25) return { x: 50, y: 6, framing: 'face', zoom: 2 };
        if (ratio <= 1.25) return { x: 50, y: 25, framing: 'portrait', zoom: 1 };
        if (scanFailed) return { x: 50, y: 100, framing: 'whole', zoom: 1 };
        if (fb === 'creature' || fy >= 34) return { x: fx, y: pct(fy, 18, 96), framing: 'creature', zoom: 1 };
        return { x: fx, y: 4, framing: fb === 'portrait' ? 'portrait' : 'standing', zoom: 1 };
    }
    if (baseFocal?.face && ratio > 1.25) return faceFocal(nw, nh, bw, bh, b);
    const win = windowFocal(nw, nh, bw, bh, b);
    if (ratio <= 1.25) return { ...win, framing: 'portrait' };
    const opH = b.maxY - b.minY;
    if (b.minY >= 0.1 || opH <= 0.8) return { ...win, framing: 'creature' };
    return { ...win, framing: fb === 'portrait' ? 'portrait' : 'standing' };
}
