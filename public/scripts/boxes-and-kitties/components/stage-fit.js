import { cardFit, computeHeadFit, coreHeadFor, estimateHeadBox, manualHeadBox, stageSpot } from '../shared/stage-fit.js';
import { readImageBounds } from './bust-fit.js';

const VARS = ['--bk-x', '--bk-y', '--bk-w', '--bk-h'];

function clearFit(slot) {
    for (const name of VARS) slot.style.removeProperty(name);
    delete slot.dataset.bkFit;
    delete slot.dataset.bkCutout;
}

const shown = el => Boolean(el && !el.hidden && el.getClientRects().length);

/** The face box saved with 'Frame the face' for the art at this address, if any. */
function savedHead(art, src) {
    for (const [key, value] of Object.entries(art?.actorSprites || {})) {
        if (typeof value !== 'string' || !value || !src || !(value === src || src.endsWith(value))) continue;
        const box = manualHeadBox(art.actorFocus?.[key] || {});
        if (box) return box;
    }
    return null;
}

function headBoxOf(img, info, url, art) {
    const manual = savedHead(art, img.getAttribute('src'));
    if (manual) return manual;
    const core = coreHeadFor(url);
    if (core) return core;
    const guess = info.rows && estimateHeadBox(info.rows, info.nw, info.nh);
    if (guess && guess.h > 0.02) return guess;
    const b = info.bounds;
    return b ? { top: b.minY, h: Math.min(0.3, (b.maxY - b.minY) * 0.3), cx: b.upperX } : null;
}

/**
 * Places each stage figure by its head: the layout sets a head size and a
 * spot, and the art is scaled and moved so its face lands there. Opaque
 * square art becomes a framed standee card instead of a ghostly cut-out.
 */
export function createStageFit({ stage, slots = [], getArt = () => null }) {
    if (!stage) return Object.freeze({ refit() {}, destroy() {} });
    let frame = 0;
    let watchedDock = null;
    const root = stage.closest('#bk-root');
    const phoneQuery = globalThis.matchMedia?.('(max-width: 768px)');
    const imgs = slots.map(slot => slot.querySelector('img')).filter(Boolean);

    const measure = () => {
        frame = 0;
        const dock = stage.parentElement?.querySelector(':scope > .bk-manuscript') || null;
        if (dock !== watchedDock) {
            if (watchedDock) observer?.unobserve(watchedDock);
            if (dock) observer?.observe(dock);
            watchedDock = dock;
        }
        const dockTop = shown(dock) ? dock.getBoundingClientRect().top : Infinity;
        const visible = slots.filter(slot => shown(slot) && slot.querySelector('img')?.naturalWidth);
        const phone = Boolean(phoneQuery?.matches);
        const layout = root?.dataset.bkLayout || '';
        const bias = root?.dataset.bkSpriteBias || 'left';
        const size = (Number.parseFloat(root?.style.getPropertyValue('--bk-actor-scale')) || 1) * (phone && globalThis.innerHeight < 700 ? 0.8 : 1);
        for (const slot of slots) {
            const img = slot.querySelector('img');
            if (!visible.includes(slot) || !img) {
                clearFit(slot);
                continue;
            }
            slot.dataset.bkFit = 'head';
            const r = slot.getBoundingClientRect();
            const url = img.currentSrc || img.src;
            const info = readImageBounds(img, url);
            const index = slot.classList.contains('bk-actor-secondary') ? 1 : 0;
            const spot = stageSpot(layout, phone, visible.length > 1, index, bias);
            const target = spot.head * r.height * size;
            const anchorX = spot.ax * r.width;
            const anchorTop = spot.ay * r.height;
            const card = !coreHeadFor(url) && !info.failed && !info.bounds;
            const head = card ? null : headBoxOf(img, info, url, getArt());
            const fit = card || !head
                ? cardFit({ target, anchorX, anchorTop })
                : computeHeadFit({ naturalWidth: info.nw, naturalHeight: info.nh, head, target, anchorX, anchorTop, floor: dockTop > r.top && dockTop < r.bottom ? dockTop - r.top + 24 : r.height });
            if (!fit) {
                clearFit(slot);
                continue;
            }
            slot.dataset.bkCutout = card || !head ? 'false' : 'true';
            slot.style.setProperty('--bk-x', `${fit.left}px`);
            slot.style.setProperty('--bk-y', `${fit.top}px`);
            slot.style.setProperty('--bk-w', `${fit.width}px`);
            slot.style.setProperty('--bk-h', `${fit.height}px`);
        }
    };
    const schedule = () => {
        if (!frame) frame = requestAnimationFrame(measure);
    };
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null;
    observer?.observe(stage);
    const looks = root && typeof MutationObserver === 'function' ? new MutationObserver(schedule) : null;
    looks?.observe(root, { attributes: true, attributeFilter: ['data-bk-layout', 'data-bk-sprite-bias', 'style'] });
    const failed = img => {
        const src = img.getAttribute('src');
        if (!src || !img.isConnected) return;
        img.dataset.bkErr = src;
        img.parentElement.hidden = true;
        img.parentElement.dataset.bkActorState = 'empty';
    };
    const onError = event => { failed(event.target); schedule(); };
    const onLoad = event => { delete event.target.dataset.bkTry; schedule(); };
    for (const img of imgs) {
        img.addEventListener('load', onLoad);
        img.addEventListener('error', onError);
        if (img.complete && !img.naturalWidth) failed(img);
    }
    return Object.freeze({
        refit: schedule,
        destroy() {
            if (frame) cancelAnimationFrame(frame);
            frame = 0;
            observer?.disconnect();
            looks?.disconnect();
            for (const img of imgs) {
                img.removeEventListener('load', onLoad);
                img.removeEventListener('error', onError);
            }
        },
    });
}
