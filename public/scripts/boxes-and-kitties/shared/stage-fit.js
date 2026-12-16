const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const round = v => Math.round(v * 100) / 100;

export const STAGE_FIT = Object.freeze({
    fill: 0.94,
    maxScale: 1.7,
    widthSlack: 1.04,
    hiddenShare: 0.54,
    headroom: 8,
    overlayShare: 0.8,
});

export function dockLineFor({ stageTop = 0, stageBottom = 0, dockTop = null } = {}) {
    const stageH = Math.max(0, stageBottom - stageTop);
    if (!stageH || !Number.isFinite(dockTop)) return 0;
    const line = clamp(stageBottom - dockTop, 0, stageH);
    return line > stageH * STAGE_FIT.overlayShare ? 0 : Math.round(line);
}

export function computeStageFit({
    naturalWidth: nw = 0, naturalHeight: nh = 0, bounds = null,
    slotWidth: slotW = 0, slotHeight: slotH = 0, slotBottom = 0,
    stageHeight: stageH = 0, dockLine = 0, roomStart = Infinity, roomEnd = Infinity,
} = {}) {
    if (!nw || !nh || !slotW || !slotH) return { scale: 1, drop: 0, lift: 0, mode: 'whole' };
    const drawScale = Math.min(slotW / nw, slotH / nh);
    const drawH = nh * drawScale;
    const b = bounds && Number(bounds.maxY) > Number(bounds.minY) ? bounds : null;
    const minY = b ? clamp(Number(b.minY), 0, 1) : 0;
    const maxY = b ? clamp(Number(b.maxY), 0, 1) : 1;
    const minX = b ? clamp(Number(b.minX ?? 0), 0, 1) : 0;
    const maxX = b ? clamp(Number(b.maxX ?? 1), 0, 1) : 1;
    const reach = Math.max(0.005, Math.abs(minX - 0.5), Math.abs(maxX - 0.5)) * nw * drawScale;
    const opH = Math.max(1, (maxY - minY) * drawH);
    let scale = b ? clamp((slotH * STAGE_FIT.fill) / opH, 1, STAGE_FIT.maxScale) : 1;
    if (b) {
        const drawW = nw * drawScale;
        const sideCap = (room, share) => (share > 0.005 && room > 0 ? room / (share * drawW) : Infinity);
        const edge = Math.min(sideCap(roomStart, 0.5 - minX), sideCap(roomEnd, maxX - 0.5));
        scale = Math.max(1, Math.min(scale, (slotW / 2) * STAGE_FIT.widthSlack / reach, edge));
    }
    const hidden = Math.max(0, dockLine - slotBottom);
    const share = STAGE_FIT.hiddenShare;
    const room = stageH > 0 ? stageH - STAGE_FIT.headroom - slotBottom : Infinity;
    const topOf = s => opH * s + Math.max(0, hidden - opH * s * share);
    if (b && topOf(scale) > room) {
        const flat = room / opH;
        const fitted = flat * share >= hidden / opH ? flat : (room - hidden) / (opH * (1 - share));
        scale = Math.max(1, Math.min(scale, fitted));
    }
    const lift = clamp(hidden - opH * scale * share, 0, Math.max(0, room - opH * scale));
    const drop = (1 - maxY) * drawH * scale;
    return { scale: round(scale), drop: Math.round(drop), lift: Math.round(lift), mode: b ? 'bounds' : 'whole' };
}
