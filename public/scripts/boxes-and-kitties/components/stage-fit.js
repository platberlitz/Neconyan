import { computeStageFit, dockLineFor } from '../shared/stage-fit.js';
import { readImageBounds } from './bust-fit.js';

function clearFit(slot) {
    slot.style.removeProperty('--bk-fit-scale');
    slot.style.removeProperty('--bk-fit-drop');
    slot.style.removeProperty('--bk-fit-lift');
    delete slot.dataset.bkFit;
}

export function createStageFit({ stage, slots = [] } = {}) {
    if (!stage) return Object.freeze({ refit() {}, destroy() {} });
    let frame = 0;
    let observer = null;
    let watchedDock = null;
    const lines = new Map();
    const onLoad = () => schedule();
    for (const slot of slots) slot?.querySelector('img')?.addEventListener('load', onLoad);

    function measure() {
        frame = 0;
        if (!stage.isConnected) return;
        const dock = stage.parentElement?.querySelector(':scope > .bk-manuscript') || null;
        if (dock !== watchedDock && observer) {
            if (watchedDock) observer.unobserve(watchedDock);
            if (dock) observer.observe(dock);
            watchedDock = dock;
        }
        const sr = stage.getBoundingClientRect();
        const dr = dock && dock.getClientRects().length ? dock.getBoundingClientRect() : null;
        const kind = stage.closest?.('.bk-table-view')?.dataset?.bkPageKind === 'choices' ? 'choices' : 'story';
        const key = `${Math.round(sr.width)}x${Math.round(sr.height)}:${kind}`;
        const measured = dockLineFor({ stageTop: sr.top, stageBottom: sr.bottom, dockTop: dr ? dr.top : null });
        const dockLine = measured > 0 ? Math.max(measured, lines.get(key) || 0) : 0;
        if (measured > 0) lines.set(key, dockLine);
        if (dockLine > 0) stage.style.setProperty('--bk-dock-h', `${dockLine}px`);
        else stage.style.removeProperty('--bk-dock-h');
        for (const slot of slots) {
            const img = slot?.querySelector('img');
            if (!slot || slot.hidden || !img?.naturalWidth || !img.naturalHeight) {
                if (slot) clearFit(slot);
                continue;
            }
            const r = slot.getBoundingClientRect();
            if (!r.width || !r.height) continue;
            const info = readImageBounds(img, img.currentSrc || img.src);
            const fit = computeStageFit({
                naturalWidth: info.nw,
                naturalHeight: info.nh,
                bounds: info.bounds,
                slotWidth: r.width,
                slotHeight: r.height,
                slotBottom: Math.max(0, sr.bottom - r.bottom),
                stageHeight: sr.height,
                dockLine,
                roomStart: (r.left + r.width / 2) - sr.left - 4,
                roomEnd: sr.right - (r.left + r.width / 2) - 4,
            });
            slot.dataset.bkFit = fit.mode;
            slot.style.setProperty('--bk-fit-scale', String(fit.scale));
            slot.style.setProperty('--bk-fit-drop', `${fit.drop}px`);
            slot.style.setProperty('--bk-fit-lift', `${fit.lift}px`);
        }
    }

    function schedule() {
        if (frame || typeof requestAnimationFrame !== 'function') return;
        frame = requestAnimationFrame(measure);
    }

    if (typeof ResizeObserver === 'function') {
        observer = new ResizeObserver(schedule);
        observer.observe(stage);
    }

    return Object.freeze({
        refit: schedule,
        destroy() {
            if (frame && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
            frame = 0;
            observer?.disconnect();
            observer = null;
            for (const slot of slots) slot?.querySelector('img')?.removeEventListener('load', onLoad);
        },
    });
}
