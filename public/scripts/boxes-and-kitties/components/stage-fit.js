import { CORE_HEADS, coreHeadFor, estimateHeadBox, faceSpot, fitPair, manualHeadBox, outfitKey } from '../shared/stage-fit.js';
import { readImageBounds } from './bust-fit.js';

const VARS = ['--bk-x', '--bk-y', '--bk-w', '--bk-h'];
const HEAD_VARS = ['--bk-head-x', '--bk-head-y', '--bk-head-s'];
const HEADS = new Map();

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
    // Home bust fallback when gm pack is absent.
    if (!manual && core === CORE_HEADS['mecha-kris'] && info.lowerFill > 0.55) return { info, head: { top: 0.026, h: 0.323, cx: 0.49 }, bounds };
    const key = `${slot.dataset.bkSpeaker}|${outfitKey(url)}`;
    let figure = HEADS.get(key);
    if (!figure) {
        figure = { head: core || (info.rows ? estimateHeadBox(info.rows, info.nw, info.nh) : null), bounds };
        if (HEADS.size >= 64) HEADS.delete(HEADS.keys().next().value);
        HEADS.set(key, figure);
    }
    return { info, ...figure, head: manual || figure.head };
}

/** New art stays hidden until its fit is written. */
export function createStageFit({ stage, slots = [], getArt = () => null }) {
    if (!stage) return Object.freeze({ refit() {}, destroy() {} });
    let frame = 0;
    const root = stage.closest('#bk-root');
    const phoneQuery = globalThis.matchMedia?.('(max-width: 768px)');
    const imgs = slots.map(slot => slot.querySelector('img')).filter(Boolean);
    const plateEl = stage.querySelector('.bk-stage-plate');
    const namesEl = stage.querySelector('.bk-stage-cast');
    const namesHome = namesEl?.parentElement;
    let namesFor = '';

    /** Where the title and the names end, for the layout that puts the portrait and the story below them. */
    const markPlate = active => {
        const style = stage.parentElement?.style;
        if (!style || !plateEl) return;
        const set = (name, value) => {
            if (style.getPropertyValue(name) !== value) style.setProperty(name, value);
        };
        // The room for the names stays while somebody speaks, so nothing moves from page to page.
        const key = active ? [stage.clientWidth, getComputedStyle(document.documentElement).fontSize, plateEl.querySelector('.bk-scene-title')?.textContent].join('|') : '';
        if (key !== namesFor) style.removeProperty('--bk-names-end');
        namesFor = key;
        if (!active) return void style.removeProperty('--bk-plate-end');
        const top = stage.getBoundingClientRect().top;
        const plateEnd = plateEl.getBoundingClientRect().bottom - top;
        set('--bk-plate-end', `${Math.ceil(plateEnd)}px`);
        if (shown(namesEl)) set('--bk-names-end', `${Math.ceil(Math.max(plateEnd, namesEl.getBoundingClientRect().bottom - top))}px`);
    };

    /** Names a figure would cover on a phone move below the faces; the figures stay where they are. */
    const clearNames = jobs => {
        if (!namesEl || !namesHome) return;
        if (namesEl.parentElement !== namesHome) namesHome.append(namesEl);
        for (const edge of ['top', 'left']) namesEl.style.removeProperty(edge);
        if (!jobs[0]?.phone || jobs[0].layout === 'nvl-overlay' || !shown(namesEl)) return;
        const top = stage.getBoundingClientRect().top;
        const names = [...namesEl.children].map(name => name.getBoundingClientRect());
        const faces = [];
        let covered = false;
        let below = 0;
        for (const { slot, rows } of jobs) {
            const box = slot.getBoundingClientRect();
            const px = name => Number.parseFloat(slot.style.getPropertyValue(name)) || 0;
            const [x, y, w, h] = VARS.map(px);
            below = Math.max(below, box.top - top + px(HEAD_VARS[1]) + px(HEAD_VARS[2]));
            if (!w || !h) continue;
            const [headX, headY, headS] = HEAD_VARS.map(px);
            faces.push({ left: box.left + headX - headS * 0.3, right: box.left + headX + headS * 0.3, top: box.top + headY, bottom: box.top + headY + headS * 0.85 });
            const left = box.left + x;
            const cutout = slot.dataset.bkCutout === 'true' && rows?.length ? rows : [[0, 1]];
            covered ||= names.some(name => {
                const row = edge => Math.floor((edge - box.top - y) / h * cutout.length);
                return cutout.slice(Math.max(0, row(name.top)), Math.max(0, row(name.bottom) + 1))
                    .some(part => part && left + part[0] * w < name.right && left + part[1] * w > name.left);
            });
        }
        if (!covered) return;
        stage.append(namesEl);
        const page = stage.parentElement?.querySelector('.bk-manuscript')?.getBoundingClientRect();
        const party = stage.querySelector('.bk-party-pips')?.getBoundingClientRect();
        const floorOver = boxes => Math.min(stage.clientHeight, ...boxes.map(box => box?.height ? box.top - top : Infinity)) - namesEl.offsetHeight - 4;
        const place = boxes => { namesEl.style.top = `${Math.round(Math.min(below + 8, floorOver(boxes)))}px`; };
        const onFace = () => [...namesEl.children].map(name => name.getBoundingClientRect())
            .some(name => faces.some(face => name.left < face.right && name.right > face.left && name.top < face.bottom && name.bottom > face.top));
        place([page, party]);
        if (!party?.height || !onFace()) return;
        // The party's pictures push the row up onto a face: the names stand beside those instead.
        namesEl.style.left = `${Math.round(party.right - stage.getBoundingClientRect().left + 6)}px`;
        place([page]);
    };

    /** Initials stand where the face would: beside a partner, level with it and clear of the title. */
    const placeInitials = (slot, look) => {
        const index = slot.classList.contains('bk-actor-secondary') ? 1 : 0;
        slot.dataset.bkFit = 'initials';
        const box = slot.getBoundingClientRect();
        const { spot } = faceSpot({ ...look, index });
        const size = 5.5 * (Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16);
        const x = spot.ax * box.width;
        const partner = slots.find(other => other !== slot && other.dataset.bkFit === 'head' && shown(other));
        let y = Number.parseFloat(partner?.style.getPropertyValue(HEAD_VARS[1])) || spot.ay * box.height;
        // On a wide stage these two lay the story over that side, so initials go to the top.
        if (!look.phone && ['phantom-stage', 'pantheon-plaque'].includes(look.layout)) y = 0.06 * box.height;
        const title = plateEl?.getBoundingClientRect();
        if (title?.height && box.left + x + size / 2 > title.left && box.left + x - size / 2 < title.right && title.bottom - box.top < box.height / 2) y = Math.max(y, title.bottom - box.top + 6);
        [x, y, size].forEach((v, n) => slot.style.setProperty(HEAD_VARS[n], `${Math.round(v)}px`));
    };

    const measure = () => {
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
        const present = slots.filter((slot) => {
            const src = slot.querySelector('img')?.getAttribute('src');
            return src && shown(slot);
        });
        const phone = Boolean(phoneQuery?.matches);
        const layout = root?.dataset.bkLayout || '';
        markPlate(phone && layout === 'nvl-overlay');
        const bias = root?.dataset.bkSpriteBias || 'left';
        const size = Number.parseFloat(root?.style.getPropertyValue('--bk-actor-scale')) || 1;
        // A crest beside the Persona takes a figure's place.
        const duo = present.length + slots.filter(slot => slot.dataset.bkInitials && shown(slot)).length > 1 || slots[0]?.parentElement?.dataset.bkCrest === 'true';
        // A pair shares one head size: a placed figure waits while its partner's picture loads.
        const waiting = duo && present.some(slot => !ready(slot.querySelector('img')));
        const jobs = [];
        for (const slot of slots) {
            const img = slot.querySelector('img');
            const d = slot.dataset;
            if (!img || !present.includes(slot)) {
                if (d.bkFit && !(d.bkInitials && shown(slot))) d.bkFit = 'pending';
                continue;
            }
            const url = img.src;
            const speaker = d.bkSpeaker || '';
            if (!ready(img)) {
                // The last picture stays until the next arrives.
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
            const { info, head, bounds } = figureOf(slot, img, url, getArt());
            jobs.push({ slot, url, speaker, layout, phone, duo, index, bias, size, stageW: r.width, stageH: r.height, nw: info.nw, nh: info.nh, head, bounds, plate, rows: info.rows });
        }
        fitPair(jobs).forEach((fit, i) => {
            if (!fit) return;
            const { slot, url, speaker, index, stageW, stageH, head, plate } = jobs[i];
            const d = slot.dataset;
            // The pair's shared head size changes only when a partner comes, goes or differs.
            const sig = [layout, phone, fit.pair ? `${duo}@${fit.pair}` : duo, index, bias, size, Math.round(stageW), Math.round(stageH), url, speaker, plate && Object.values(plate).map(Math.round)].join('|');
            if (d.bkFitSig === sig && d.bkFit === 'head') return;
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
        for (const slot of slots) if (slot.dataset.bkInitials && shown(slot)) placeInitials(slot, { layout, phone, duo, bias });
        clearNames(jobs);
    };
    const schedule = () => {
        if (!frame) frame = requestAnimationFrame(measure);
    };
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => measure()) : null;
    observer?.observe(stage);
    for (const part of [plateEl, namesEl]) if (part) observer?.observe(part);
    const looks = root && typeof MutationObserver === 'function' ? new MutationObserver(() => measure()) : null;
    looks?.observe(root, { attributes: true, attributeFilter: ['data-bk-layout', 'data-bk-sprite-bias', 'style'] });
    const swaps = typeof MutationObserver === 'function' ? new MutationObserver(() => measure()) : null;
    for (const slot of slots) swaps?.observe(slot, { attributes: true, subtree: true, attributeFilter: ['src', 'hidden', 'data-bk-speaker', 'data-bk-solo'] });
    for (const img of imgs) img.addEventListener('load', measure);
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
                img.removeEventListener('load', measure);
            }
        },
    });
}
