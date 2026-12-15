/* Cached opaque-bounds and aspect-ratio framing for battle bust medallions. */
const CACHE = new Map();
const pct = (v, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, Math.round(v)));

export function computeBustFraming({ naturalWidth: nw = 0, naturalHeight: nh = 0, boxWidth: bw = 128, boxHeight: bh = 96, bounds = null, baseFocal = null } = {}) {
    const fx = Number.isFinite(Number(baseFocal?.x)) ? Number(baseFocal.x) : 50;
    const fy = Number.isFinite(Number(baseFocal?.y)) ? Number(baseFocal.y) : 20;
    const fb = baseFocal?.framing || 'standing';
    if (!nw || !nh) return { x: fx, y: fy, framing: fb };
    const ratio = nh / nw;
    if (ratio <= 1.25) {
        const y = bounds && bounds.minY > 0.1 ? pct((bounds.minY + (bounds.maxY - bounds.minY) * 0.34) * 100, 15, 75) : 25;
        return { x: bounds ? pct(bounds.upperX * 100, 25, 75) : 50, y, framing: 'portrait' };
    }
    const minY = bounds ? Number(bounds.minY) : 0;
    const opH = Math.max(0.05, (bounds ? Number(bounds.maxY) : 1) - minY);
    const over = Math.max(0.05, 1 - Math.min(0.85, (Math.max(1, bh) / Math.max(1, bw)) / ratio));
    if (bounds ? (minY >= 0.1 || opH <= 0.8) : (fb === 'creature' || fy >= 34)) {
        return { x: bounds ? pct(bounds.upperX * 100, 25, 75) : fx, y: pct((Math.max(0, minY - 0.01) / over) * 100, 18, 96), framing: 'creature' };
    }
    return { x: bounds ? pct(bounds.upperX * 100, 25, 75) : fx, y: bounds ? pct((Math.max(0, minY - 0.01) / over) * 100, 0, 22) : 4, framing: fb === 'portrait' ? 'portrait' : 'standing' };
}

function scanBounds(img) {
    if (typeof document === 'undefined' || !img?.naturalWidth || !img?.naturalHeight) return null;
    try {
        const w = Math.min(48, img.naturalWidth);
        const h = Math.min(72, Math.max(1, Math.round((w * img.naturalHeight) / img.naturalWidth)));
        const cv = document.createElement('canvas');
        cv.width = w; cv.height = h;
        const ctx = cv.getContext('2d', { willReadFrequently: true });
        if (!ctx) return null;
        ctx.drawImage(img, 0, 0, w, h);
        const d = ctx.getImageData(0, 0, w, h).data;
        let x0 = w, y0 = h, x1 = -1, y1 = -1, tr = 0;
        for (let i = 3, p = 0; i < d.length; i += 4, p += 1) {
            if (d[i] <= 20) { tr += 1; continue; }
            const x = p % w, y = (p - x) / w;
            if (x < x0) x0 = x;
            if (x > x1) x1 = x;
            if (y < y0) y0 = y;
            if (y > y1) y1 = y;
        }
        if (x1 < x0 || y1 < y0 || !tr) return null;
        const cap = Math.min(y1 + 1, Math.ceil(y0 + (y1 - y0 + 1) * 0.42));
        let sx = 0, sw = 0;
        for (let y = y0; y < cap; y += 1) {
            for (let x = x0; x <= x1; x += 1) {
                const a = d[((y * w) + x) * 4 + 3];
                if (a > 20) { sx += x * a; sw += a; }
            }
        }
        return { minX: x0 / w, minY: y0 / h, maxX: (x1 + 1) / w, maxY: (y1 + 1) / h, upperX: sw > 0 ? (sx / sw) / w : (x0 + x1 + 1) / (2 * w) };
    } catch { return null; }
}

export function fitBattleBust(img, el, url, baseFocal) {
    if (!img || !el || !url) return;
    const run = () => {
        if (!img.naturalWidth || !img.naturalHeight) return;
        let info = CACHE.get(url);
        if (!info) {
            info = { nw: img.naturalWidth, nh: img.naturalHeight, bounds: scanBounds(img) };
            if (CACHE.size >= 128) CACHE.delete(CACHE.keys().next().value);
            CACHE.set(url, info);
        }
        const r = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
        const fit = computeBustFraming({ naturalWidth: info.nw, naturalHeight: info.nh, boxWidth: r?.width || 128, boxHeight: r?.height || 96, bounds: info.bounds, baseFocal });
        el.dataset.bkFraming = fit.framing;
        el.style.setProperty('--bk-focal-x', `${fit.x}%`);
        el.style.setProperty('--bk-focal-y', `${fit.y}%`);
    };
    if (img.complete && img.naturalWidth > 0) run();
    else img.addEventListener('load', run, { once: true });
}
