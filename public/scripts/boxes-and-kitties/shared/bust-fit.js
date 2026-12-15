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
