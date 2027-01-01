import { computeBustFraming } from '../shared/bust-fit.js';

const CACHE = new Map();
const FITS = new WeakMap();
let observer = null;

function scanBounds(img) {
    if (typeof document === 'undefined' || !img?.naturalWidth || !img?.naturalHeight) return { bounds: null, failed: true };
    try {
        const w = Math.min(48, img.naturalWidth);
        const h = Math.min(72, Math.max(1, Math.round((w * img.naturalHeight) / img.naturalWidth)));
        const cv = document.createElement('canvas');
        cv.width = w; cv.height = h;
        const ctx = cv.getContext('2d', { willReadFrequently: true });
        if (!ctx) return { bounds: null, failed: true };
        // Shrink in two steps, so a large picture is outlined as tightly as a small one.
        const mid = document.createElement('canvas');
        mid.width = Math.min(img.naturalWidth, w * 4);
        mid.height = Math.min(img.naturalHeight, h * 4);
        mid.getContext('2d')?.drawImage(img, 0, 0, mid.width, mid.height);
        ctx.drawImage(mid, 0, 0, w, h);
        const d = ctx.getImageData(0, 0, w, h).data;
        let x0 = w, y0 = h, x1 = -1, y1 = -1, tr = 0, lo = 0;
        const ly = Math.floor(h * 0.9);
        const rows = Array(h).fill(null);
        for (let i = 3, p = 0; i < d.length; i += 4, p += 1) {
            if (d[i] <= 20) { tr += 1; continue; }
            const x = p % w, y = (p - x) / w;
            if (y === ly) lo += 1;
            const row = rows[y] ||= [x / w, (x + 1) / w];
            row[1] = (x + 1) / w;
            if (x < x0) x0 = x;
            if (x > x1) x1 = x;
            if (y < y0) y0 = y;
            if (y > y1) y1 = y;
        }
        if (x1 < x0 || y1 < y0) return { bounds: null, failed: false, empty: true };
        if (tr < 0.06 * w * h) return { bounds: null, failed: false, empty: false };
        const cap = Math.min(y1 + 1, Math.ceil(y0 + (y1 - y0 + 1) * 0.42));
        let sx = 0, sw = 0;
        for (let y = y0; y < cap; y += 1) {
            for (let x = x0; x <= x1; x += 1) {
                const a = d[((y * w) + x) * 4 + 3];
                if (a > 20) { sx += x * a; sw += a; }
            }
        }
        return { bounds: { minX: x0 / w, minY: y0 / h, maxX: (x1 + 1) / w, maxY: (y1 + 1) / h, upperX: sw > 0 ? (sx / sw) / w : (x0 + x1 + 1) / (2 * w) }, rows, lowerFill: lo / w, failed: false, empty: false };
    } catch {
        return { bounds: null, failed: true, empty: false };
    }
}

export function readImageBounds(img, url) {
    let info = url ? CACHE.get(url) : null;
    if (info) return info;
    const scan = scanBounds(img);
    info = { nw: img.naturalWidth, nh: img.naturalHeight, bounds: scan.bounds, rows: scan.rows, lowerFill: scan.lowerFill, failed: scan.failed, empty: Boolean(scan.empty) };
    if (url && info.nw && !info.empty && !info.failed) {
        if (CACHE.size >= 128) CACHE.delete(CACHE.keys().next().value);
        CACHE.set(url, info);
    }
    return info;
}

const loaded = img => Boolean(img.complete && img.naturalWidth > 0);
/** A redraw can put the picture already on screen in place of the one the card was made with. */
const pictureIn = (el, job) => el.querySelector?.('img') || job.img;

function applyFit(el) {
    const job = FITS.get(el);
    if (!job || !el.isConnected) return false;
    const { url, baseFocal } = job;
    const img = pictureIn(el, job);
    if (!img.naturalWidth || !img.naturalHeight) return false;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return false;
    const info = readImageBounds(img, url);
    if (info.empty && typeof img.decode === 'function' && img.dataset?.bkDecodeWait !== url) {
        if (img.dataset) img.dataset.bkDecodeWait = url;
        const retry = () => { if (el.isConnected) applyFit(el); };
        img.decode().then(retry, retry);
        return false;
    }
    const fit = computeBustFraming({ naturalWidth: info.nw, naturalHeight: info.nh, boxWidth: r.width, boxHeight: r.height, bounds: info.bounds, baseFocal, scanFailed: info.failed });
    el.dataset.bkFraming = fit.framing;
    el.style.setProperty('--bk-focal-x', `${fit.x}%`);
    el.style.setProperty('--bk-focal-y', `${fit.y}%`);
    if (fit.zoom > 1 || baseFocal?.face) el.style.setProperty('--bk-focal-zoom', String(fit.zoom));
    else el.style.removeProperty('--bk-focal-zoom');
    return true;
}

const WATCHED = new Set();
const PENDING = new Set();

function watch(el) {
    if (!el) for (const t of [...PENDING]) if (!t.isConnected) FITS.get(t)?.stop();
    if (typeof ResizeObserver !== 'function') return;
    observer ||= new ResizeObserver((entries) => {
        for (const entry of entries) if (entry.target.isConnected) applyFit(entry.target);
    });
    for (const t of WATCHED) {
        if (t.isConnected) continue;
        observer.unobserve(t);
        WATCHED.delete(t);
    }
    if (el?.isConnected) {
        WATCHED.add(el);
        observer.observe(el);
    }
}

export function fitBattleBust(img, el, url, baseFocal) {
    if (!img || !el || !url) return watch();
    FITS.get(el)?.stop();
    const ac = new AbortController();
    const job = { img, url, baseFocal, frame: 0, stop: () => { globalThis.cancelAnimationFrame?.(job.frame); ac.abort(); PENDING.delete(el); } };
    FITS.set(el, job);
    let tries = 0;
    let shown = false;
    const attempt = () => {
        PENDING.delete(el);
        // A card may be attached a little after it is made; one that was shown and removed is done.
        if (shown && !el.isConnected) return;
        shown = el.isConnected;
        if (shown && !loaded(pictureIn(el, job))) return;
        if (!applyFit(el) && tries++ < 31 && typeof requestAnimationFrame === 'function') {
            PENDING.add(el);
            job.frame = requestAnimationFrame(attempt);
        } else watch(el);
    };
    if (!loaded(img)) img.addEventListener('load', () => { globalThis.cancelAnimationFrame?.(job.frame); attempt(); }, { once: true, signal: ac.signal });
    attempt();
}
