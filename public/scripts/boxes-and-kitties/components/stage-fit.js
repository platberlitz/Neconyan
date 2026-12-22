import { CORE_HEADS, coreHeadFor, estimateHeadBox, fitPair, manualHeadBox, outfitKey } from '../shared/stage-fit.js';
import { readImageBounds } from './bust-fit.js';

const VARS = ['--bk-x', '--bk-y', '--bk-w', '--bk-h'];
const HEAD_VARS = ['--bk-head-x', '--bk-head-y', '--bk-head-s'];
const HEADS = new Map();

function clearFit(slot) {
    for (const name of [...VARS, ...HEAD_VARS]) slot.style.removeProperty(name);
    for (const key of ['bkFit', 'bkCutout', 'bkFitSig', 'bkFitGlide']) delete slot.dataset[key];
}

const shown = el => Boolean(el && !el.hidden && el.getClientRects().length);
const ready = img => Boolean(img.complete && img.naturalWidth);

function savedHead(art, src) {
    for (const [key, value] of Object.entries(art?.actorSprites || {})) {
        if (typeof value !== 'string' || !value || !src || !(value === src || src.endsWith(value))) continue;
        const box = manualHeadBox(art.actorFocus?.[key] || {});
        if (box) return box;
    }
    return null;
}

/** One head box per character and outfit. */
function figureOf(slot, img, url, art) {
    const info = readImageBounds(img, url);
    const core = coreHeadFor(url);
    const bounds = info.failed ? core?.bounds : info.bounds;
    const manual = savedHead(art, img.getAttribute('src'));
    if (manual) return { info, head: manual, bounds };
    // Home bust fallback when gm pack is absent.
    if (core === CORE_HEADS['mecha-kris'] && info.lowerFill > 0.55) return { info, head: { top: 0.026, h: 0.323, cx: 0.49 }, bounds };
    const key = `${slot.dataset.bkSpeaker}|${outfitKey(url)}`;
    let figure = HEADS.get(key);
    if (!figure) {
        figure = { head: core || (info.rows ? estimateHeadBox(info.rows, info.nw, info.nh) : null), bounds };
        if (HEADS.size >= 64) HEADS.delete(HEADS.keys().next().value);
        HEADS.set(key, figure);
    }
    return { info, ...figure };
}

/** New art stays hidden until its fit is written. */
export function createStageFit({ stage, slots = [], getArt = () => null }) {
    if (!stage) return Object.freeze({ refit() {}, destroy() {} });
    let frame = 0;
    const root = stage.closest('#bk-root');
    const phoneQuery = globalThis.matchMedia?.('(max-width: 768px)');
    const imgs = slots.map(slot => slot.querySelector('img')).filter(Boolean);
    const plateEl = stage.querySelector('.bk-stage-plate');

    const measure = () => {
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
        const present = slots.filter((slot) => {
            const src = slot.querySelector('img')?.getAttribute('src');
            return src && shown(slot) && slot.querySelector('img').dataset.bkErr !== src;
        });
        const phone = Boolean(phoneQuery?.matches);
        const layout = root?.dataset.bkLayout || '';
        const bias = root?.dataset.bkSpriteBias || 'left';
        const size = Number.parseFloat(root?.style.getPropertyValue('--bk-actor-scale')) || 1;
        const duo = present.length > 1;
        // A pair shares one head size: a placed figure holds still while its partner's picture loads.
        const waiting = duo && present.some(slot => !ready(slot.querySelector('img')));
        const jobs = [];
        for (const slot of slots) {
            const img = slot.querySelector('img');
            const d = slot.dataset;
            if (!img || !present.includes(slot)) {
                if (d.bkFit) d.bkFit = 'pending';
                continue;
            }
            const url = img.src;
            const speaker = d.bkSpeaker || '';
            if (!ready(img)) {
                // The last picture stays painted until the next one arrives, so the same character keeps their place.
                const placed = d.bkFit === 'head' && d.bkFitSig?.startsWith(`${layout}|${phone}|`) && d.bkFitSig.includes(`|${speaker}|`);
                if (!placed) d.bkFit = 'pending';
                continue;
            }
            if (!d.bkFit) d.bkFit = 'pending';
            const index = slot.classList.contains('bk-actor-secondary') ? 1 : 0;
            if (waiting && d.bkFit === 'head' && d.bkFitSig?.includes(`|${url}|${speaker}|`)) continue;
            const r = slot.getBoundingClientRect();
            const p = plateEl?.isConnected && !plateEl.hidden ? plateEl.getBoundingClientRect() : null;
            const plate = p?.width && p.bottom - r.top < r.height / 2 ? { left: p.left - r.left, right: p.right - r.left, bottom: p.bottom - r.top } : null;
            jobs.push({ slot, url, speaker, r, index, plate });
        }
        const art = getArt();
        const figures = jobs.map((job) => {
            const { info, head, bounds } = figureOf(job.slot, job.slot.querySelector('img'), job.url, art);
            job.head = head;
            return { layout, phone, duo, index: job.index, bias, size, stageW: job.r.width, stageH: job.r.height, nw: info.nw, nh: info.nh, head, bounds, plate: job.plate };
        });
        const fits = fitPair(figures);
        jobs.forEach((job, i) => {
            // The pair's shared head size rides on the duo flag: it changes only when a partner comes, goes or differs.
            const pair = duo && fits[i]?.pair ? `${duo}@${fits[i].pair}` : duo;
            job.sig = [layout, phone, pair, job.index, bias, size, Math.round(job.r.width), Math.round(job.r.height), job.url, job.speaker, job.plate && Object.values(job.plate).map(Math.round)].join('|');
        });
        fits.forEach((fit, i) => {
            const { slot, sig, speaker, head } = jobs[i];
            const d = slot.dataset;
            if (!fit || (d.bkFitSig === sig && d.bkFit === 'head')) return;
            if (d.bkFit === 'head' && d.bkFitSig?.endsWith(`|${speaker}`)) d.bkFitGlide = '';
            else delete d.bkFitGlide;
            [fit.left, fit.top, fit.width, fit.height].forEach((v, n) => slot.style.setProperty(VARS[n], `${v}px`));
            // Where the head sits, so mood marks land beside it.
            const at = fit.cutout && head ? [fit.left + head.cx * fit.width, fit.top + head.top * fit.height, head.h * fit.height] : [fit.left + fit.width / 2, fit.top + fit.height * 0.08, fit.width * 0.4];
            at.forEach((v, n) => slot.style.setProperty(HEAD_VARS[n], `${Math.round(v)}px`));
            d.bkCutout = String(fit.cutout);
            d.bkFitSig = sig;
            d.bkFit = 'head';
        });
    };
    const schedule = () => {
        if (!frame) frame = requestAnimationFrame(measure);
    };
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => measure()) : null;
    observer?.observe(stage);
    if (plateEl) observer?.observe(plateEl);
    const looks = root && typeof MutationObserver === 'function' ? new MutationObserver(() => measure()) : null;
    looks?.observe(root, { attributes: true, attributeFilter: ['data-bk-layout', 'data-bk-sprite-bias', 'style'] });
    const swaps = typeof MutationObserver === 'function' ? new MutationObserver(() => measure()) : null;
    for (const slot of slots) swaps?.observe(slot, { attributes: true, subtree: true, attributeFilter: ['src', 'hidden', 'data-bk-speaker', 'data-bk-solo'] });
    const failed = img => {
        const src = img.getAttribute('src');
        if (!src || !img.isConnected) return;
        img.dataset.bkErr = src;
        img.parentElement.hidden = true;
        img.parentElement.dataset.bkActorState = 'empty';
        clearFit(img.parentElement);
    };
    const onError = event => { failed(event.target); measure(); };
    const onLoad = event => { delete event.target.dataset.bkTry; measure(); };
    for (const img of imgs) {
        img.addEventListener('load', onLoad);
        img.addEventListener('error', onError);
        if (img.complete && img.getAttribute('src') && !img.naturalWidth) failed(img);
    }
    measure();
    return Object.freeze({
        refit: schedule,
        destroy() {
            if (frame) cancelAnimationFrame(frame);
            frame = 0;
            observer?.disconnect();
            looks?.disconnect();
            swaps?.disconnect();
            for (const img of imgs) {
                img.removeEventListener('load', onLoad);
                img.removeEventListener('error', onError);
            }
        },
    });
}
