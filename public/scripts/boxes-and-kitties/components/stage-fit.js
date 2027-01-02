import { CORE_HEADS, coreHeadFor, estimateHeadBox, faceLift, faceSpot, fitPair, manualHeadBox, outfitKey } from '../shared/stage-fit.js';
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

function figureOf(slot, img, url, art) {
    const info = readImageBounds(img, url);
    const core = coreHeadFor(url);
    const bounds = info.failed ? core?.bounds : info.bounds;
    const manual = savedHead(art, img.getAttribute('src'));
    // Home bust fallback when gm pack is absent.
    if (!manual && core === CORE_HEADS['mecha-kris'] && info.lowerFill > 0.55) return { info, head: { top: 0.026, h: 0.323, cx: 0.49 }, bounds };
    // The current image decides whether to use a frame. Cutouts alone share
    // alignment across expressions so the head does not jump as poses change.
    if (!bounds) return { info, head: null, bounds: null };
    const key = `${slot.dataset.bkSpeaker}|${outfitKey(url)}`;
    let figure = HEADS.get(key);
    if (!figure) {
        figure = { head: core || (info.rows ? estimateHeadBox(info.rows, info.nw, info.nh) : null), bounds };
        if (HEADS.size >= 64) HEADS.delete(HEADS.keys().next().value);
        HEADS.set(key, figure);
    }
    return { info, ...figure, head: manual || figure.head };
}

export function createStageFit({ stage, slots = [], getArt = () => null, onFaces = null }) {
    if (!stage) return Object.freeze({ refit() {}, destroy() {} });
    let frame = 0;
    const root = stage.closest('#bk-root');
    const table = stage.closest('.bk-table-view');
    const phoneQuery = globalThis.matchMedia?.('(max-width: 768px)');
    const sidewaysQuery = globalThis.matchMedia?.('(max-height: 540px) and (orientation: landscape) and (pointer: coarse)');
    const shortPortrait = globalThis.matchMedia?.('(max-width: 768px) and (max-height: 700px) and (orientation: portrait)');
    const imgs = slots.map(slot => slot.querySelector('img')).filter(Boolean);
    const plateEl = stage.querySelector('.bk-stage-plate');
    const namesEl = stage.querySelector('.bk-stage-cast');
    const namesHome = namesEl?.parentElement;
    const partyPips = stage.querySelector('.bk-party-pips');
    const meet = (one, other) => one.left < other.right && one.right > other.left && one.top < other.bottom && one.bottom > other.top;
    let namesFor = '';
    let facesFor = '';
    let faceEnd = 0;
    const placed = new Map();
    const glides = new WeakMap();
    const calm = () => Boolean(root?.matches?.('[data-bk-perf="lite"], [data-bk-motion="off"]')
        || globalThis.document?.body?.classList?.contains('reduced-motion')
        || globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);

    const markPlate = active => {
        const style = stage.parentElement?.style;
        if (!style || !plateEl) return;
        const set = (name, value) => {
            if (style.getPropertyValue(name) !== value) style.setProperty(name, value);
        };
        const key = active ? [stage.clientWidth, getComputedStyle(document.documentElement).fontSize, plateEl.querySelector('.bk-scene-title')?.textContent].join('|') : '';
        if (key !== namesFor) style.removeProperty('--bk-names-end');
        namesFor = key;
        if (!active) return void style.removeProperty('--bk-plate-end');
        const before = style.getPropertyValue('--bk-plate-end') + style.getPropertyValue('--bk-names-end');
        const top = stage.getBoundingClientRect().top;
        const plateEnd = plateEl.getBoundingClientRect().bottom - top;
        set('--bk-plate-end', `${Math.ceil(plateEnd)}px`);
        if (shown(namesEl)) set('--bk-names-end', `${Math.ceil(Math.max(plateEnd, namesEl.getBoundingClientRect().bottom - top))}px`);
        if (before !== style.getPropertyValue('--bk-plate-end') + style.getPropertyValue('--bk-names-end')) onFaces?.([]);
    };

    const bringNamesHome = () => {
        if (!namesEl || !namesHome) return;
        if (namesEl.parentElement !== namesHome) namesHome.append(namesEl);
        for (const edge of ['top', 'left', 'right']) namesEl.style.removeProperty(edge);
    };

    const faceOf = ({ slot, head, initials = false }) => {
        const box = slot.getBoundingClientRect();
        const [x, y, size] = HEAD_VARS.map(name => Number.parseFloat(slot.style.getPropertyValue(name)) || 0);
        const [wide, tall] = initials ? [0.5, 1] : head?.guess ? [0.375, 1.25] : [0.3, 0.85];
        return { left: box.left + x - size * wide, right: box.left + x + size * wide, top: box.top + y, bottom: box.top + y + size * tall, chin: box.top + y + size * (head?.chin ?? (head?.guess ? tall : 1)) };
    };

    const smallPortraits = () => [...stage.querySelectorAll('.bk-pip-portrait, .bk-crest:has(> [data-bk-portrait="true"])')]
        .filter(node => shown(node) && getComputedStyle(node).opacity !== '0' && getComputedStyle(node).visibility !== 'hidden')
        .map(node => node.getBoundingClientRect())
        .map(({ left, right, top, bottom }) => ({ left, right, top, bottom, chin: bottom }));

    const nearestClear = (box, room, obstacles) => {
        const ys = [box.top, room.top, room.bottom - box.height, ...obstacles.flatMap(block => [block.top - box.height - 1, block.bottom + 1])];
        let best;
        for (const top of ys) {
            const bottom = top + box.height;
            const dy = Math.abs(top - box.top);
            if (top < room.top || bottom > room.bottom || (best && dy >= best.distance)) continue;
            const across = obstacles.filter(block => top < block.bottom && bottom > block.top);
            const xs = [box.left, room.left, room.right - box.width, ...across.flatMap(block => [block.left - box.width - 1, block.right + 1])];
            for (const left of xs) {
                const right = left + box.width;
                const distance = dy + Math.abs(left - box.left);
                if (left < room.left || right > room.right || (best && distance >= best.distance)) continue;
                if (!across.some(block => left < block.right && right > block.left)) best = { left, right, top, bottom, distance };
            }
        }
        return best;
    };

    const clearPartyFaces = (faces, active) => {
        const tiles = [...partyPips?.children ?? []];
        for (const tile of tiles) tile.style.removeProperty('translate');
        if (!active || !faces.length || !shown(partyPips) || getComputedStyle(partyPips).visibility === 'hidden') return;

        const room = stage.getBoundingClientRect();
        const portraits = faces.map(face => ({ ...face, bottom: Math.max(face.bottom, face.chin) }));
        const obstacles = [...portraits, ...titleLines(), ...[...namesEl?.children ?? []].filter(shown).map(name => name.getBoundingClientRect())];
        const displaced = [];
        for (const tile of tiles.filter(shown)) {
            const box = tile.getBoundingClientRect();
            if (portraits.some(face => meet(box, face))) displaced.push({ tile, box });
            else obstacles.push(box);
        }
        for (const { tile, box } of displaced) {
            const best = nearestClear(box, room, obstacles);
            if (best) tile.style.translate = `${best.left - box.left}px ${best.top - box.top}px`;
            obstacles.push(best ?? box);
        }
    };

    const headings = [...plateEl?.querySelectorAll('.bk-scene-title, .bk-scene-location') ?? []];
    const labelTranslations = new Set();
    const wrappedHeadings = new Set();
    const unwrap = node => {
        for (const property of ['block-size', 'inline-size', 'overflow-wrap']) node.style.removeProperty(property);
    };
    const resetLabels = () => {
        for (const label of labelTranslations) label.style.removeProperty('translate');
        for (const heading of wrappedHeadings) unwrap(heading);
        labelTranslations.clear();
        wrappedHeadings.clear();
    };

    const wrapHeading = (node, range, room, occupied) => {
        node.style.blockSize = `${node.getBoundingClientRect().height}px`;
        node.style.overflowWrap = 'normal';
        node.style.inlineSize = 'min-content';
        const box = range.getBoundingClientRect();
        const spot = nearestClear(box, room, occupied);
        if (spot) wrappedHeadings.add(node);
        else unwrap(node);
        return { box, spot };
    };

    const clearPaintedLabels = (writing, bleed = false, jobs = []) => {
        const visible = node => shown(node) && getComputedStyle(node).visibility === 'visible' && Number(getComputedStyle(node).opacity) > 0;
        const art = [...stage.querySelectorAll('.bk-crest, .bk-stage-crest')].filter(visible).map(node => node.getBoundingClientRect());
        for (const slot of slots.filter(visible)) {
            const initials = slot.dataset.bkFit === 'initials';
            if (bleed && initials) art.push(faceOf({ slot, initials: true }));
            const img = slot.querySelector('img');
            if (!img || !ready(img) || !visible(img)) continue;
            if (bleed && !initials && slot.dataset.bkFit === 'head') {
                const job = jobs.find(entry => entry.slot === slot);
                if (job) {
                    const face = faceOf({ slot, head: job.head });
                    art.push({ ...face, bottom: Math.max(face.bottom, face.chin) });
                }
            }
            const box = img.getBoundingClientRect();
            const rows = slot.dataset.bkCutout === 'true' && readImageBounds(img, img.src).rows;
            if (!rows) {
                art.push(box);
                continue;
            }
            for (const [i, span] of rows.entries()) if (span) art.push({
                left: box.left + span[0] * box.width, right: box.left + span[1] * box.width,
                top: box.top + i * box.height / rows.length, bottom: box.top + (i + 1) * box.height / rows.length,
            });
        }
        if (!art.length) return false;

        const plate = stage.querySelector('.bk-plate').getBoundingClientRect();
        const story = (writing || bleed) && stage.parentElement?.querySelector('.bk-manuscript')?.getBoundingClientRect();
        const room = {
            left: plate.left, right: plate.right, top: plate.top,
            bottom: story && story.top > plate.top ? Math.min(plate.bottom, story.top) : plate.bottom,
        };
        if (writing) art.push(...titleLines());
        const labels = [...(writing ? [] : headings), ...namesEl?.children ?? []].filter(visible).map(node => {
            const range = document.createRange();
            range.selectNodeContents(node);
            const box = headings.includes(node) ? range.getBoundingClientRect() : node.getBoundingClientRect();
            return { node, range, box };
        }).filter(({ box }) => box.width && box.height);
        const clear = ({ box }) => box.left >= room.left && box.right <= room.right
            && box.top >= room.top && box.bottom <= room.bottom && !art.some(block => meet(box, block));
        const occupied = [...art, ...labels.filter(clear).map(({ box }) => box)];
        for (const { node, range, box } of labels.filter(label => !clear(label))) {
            let source = box;
            let spot = nearestClear(box, room, occupied);
            if (!spot && !writing && headings.includes(node)) {
                ({ box: source, spot } = wrapHeading(node, range, room, occupied));
            }
            if (spot) {
                node.style.translate = `${spot.left - source.left}px ${spot.top - source.top}px`;
                labelTranslations.add(node);
            }
            occupied.push(spot ?? box);
        }
        return true;
    };

    const markFaces = (jobs, phone, layout) => {
        const style = stage.parentElement?.style;
        if (!style) return;
        const active = phone && layout !== 'nvl-overlay';
        const key = active ? [layout, stage.clientWidth, stage.clientHeight, getComputedStyle(document.documentElement).fontSize, plateEl?.querySelector('.bk-scene-title')?.textContent].join('|') : '';
        if (key !== facesFor) faceEnd = 0;
        facesFor = key;
        const seen = active || sidewaysQuery?.matches ? jobs.filter(({ slot }) => slot.dataset.bkFit === 'head' && getComputedStyle(slot).visibility !== 'hidden') : [];
        const faces = seen.map(faceOf);
        const top = stage.getBoundingClientRect().top;
        if (active) faceEnd = Math.min(stage.clientHeight / 2, Math.max(faceEnd, ...faces.map((face, i) => Math.ceil(Math.max(face.bottom, face.chin) - top + (seen[i].lift || 0)))));
        const value = faceEnd > 0 ? `${faceEnd}px` : '';
        if (style.getPropertyValue('--bk-face-end') !== value) {
            if (value) style.setProperty('--bk-face-end', value);
            else style.removeProperty('--bk-face-end');
        }
        const small = sidewaysQuery?.matches ? smallPortraits() : [];
        if (faces.length || small.length) onFaces?.([...faces, ...small]);
    };

    const clearNames = (jobs, writing) => {
        if (!namesEl || !namesHome) return;
        if ((!writing && root?.dataset.bkLayout === 'nvl-overlay') || !shown(namesEl) || slots.every(slot => getComputedStyle(slot).visibility === 'hidden')) return;
        const room = stage.getBoundingClientRect();
        const boxes = () => [...namesEl.children].map(name => name.getBoundingClientRect());
        const names = boxes();
        const heading = writing || (!phoneQuery?.matches && root?.dataset.bkLayout === 'tactical-minimal') ? titleLines() : [];
        const faces = [];
        let covered = false;
        let below = 0;
        for (const slot of slots) {
            const job = jobs.find(entry => entry.slot === slot);
            const initials = slot.dataset.bkFit === 'initials' && shown(slot);
            if (!job && !initials) continue;
            const box = slot.getBoundingClientRect();
            const px = name => Number.parseFloat(slot.style.getPropertyValue(name)) || 0;
            const [x, y, w, h] = VARS.map(px);
            const [headX, headY, headS] = HEAD_VARS.map(px);
            below = Math.max(below, box.top - room.top + headY + headS);
            if (initials) {
                const badge = { left: box.left + headX - headS / 2, right: box.left + headX + headS / 2, top: box.top + headY, bottom: box.top + headY + headS };
                faces.push(badge);
                covered ||= names.some(name => meet(name, badge));
                continue;
            }
            if (!w || !h) continue;
            const face = faceOf(job);
            if (writing) face.bottom = Math.max(face.bottom, face.chin);
            faces.push(face);
            below = Math.max(below, face.bottom - room.top);
            if (writing) {
                covered ||= names.some(name => meet(name, face));
                continue;
            }
            const left = box.left + x;
            const cutout = slot.dataset.bkCutout === 'true' && job.rows?.length ? job.rows : [[0, 1]];
            covered ||= names.some(name => {
                const row = edge => Math.floor((edge - box.top - y) / h * cutout.length);
                return cutout.slice(Math.max(0, row(name.top)), Math.max(0, row(name.bottom) + 1))
                    .some(part => part && left + part[0] * w < name.right && left + part[1] * w > name.left);
            });
        }
        if (!covered && !names.some(name => heading.some(line => meet(name, line)))) return;
        stage.append(namesEl);
        const seen = node => { const box = node && shown(node) && getComputedStyle(node).opacity !== '0' ? node.getBoundingClientRect() : null; return box?.height ? box : null; };
        const beside = box => box && box.left < room.right && box.right > room.left;
        const story = seen(stage.parentElement?.querySelector('.bk-manuscript'));
        const page = beside(story) && story.top > room.top ? story : null;
        const party = seen(partyPips);
        const taken = [...faces, page, party, ...(jobs[0]?.phone ? [] : [...stage.querySelectorAll('.bk-crest, .bk-caption')].map(seen))].filter(Boolean);
        const floorOver = blocks => Math.min(stage.clientHeight, ...blocks.map(box => box ? box.top - room.top : Infinity)) - namesEl.offsetHeight - 4;
        const place = top => { namesEl.style.top = `${Math.round(top)}px`; };
        const wanted = Math.min(below + 8, floorOver([page, party]));
        const blocked = (blocks, by = 0) => boxes().some(name => blocks.some(block => meet({ left: name.left, right: name.right, top: name.top + by, bottom: name.bottom + by }, block)));
        const above = Math.floor(Math.min(room.bottom, ...faces.map(face => face.top)) - room.top) - namesEl.offsetHeight;
        const start = writing && above >= 0 ? Math.min(above, floorOver([page])) : wanted;
        const guards = [...taken, ...heading];
        place(start);
        if ((!writing || start >= 0) && !blocked(!writing && jobs[0]?.phone ? faces : guards)) return;
        const widest = Math.max(...boxes().map(name => name.width));
        const frame = (left, right) => {
            namesEl.style.left = `${Math.round(left - room.left)}px`;
            namesEl.style.right = `${Math.round(room.right - right)}px`;
        };
        const edges = [room.left + 8, room.right - 8];
        if (party && !writing) {
            // The party's pictures push the row up onto a face: the names stand beside those instead.
            frame(party.right + 6, edges[1]);
            place(Math.min(below + 8, floorOver([page])));
            if (!blocked([...faces, ...heading])) return;
        }
        // The nearest clear place: the whole width first, then a column beside the faces.
        const sides = [edges, [edges[0], Math.min(...faces.map(face => face.left)) - 4], [Math.max(...faces.map(face => face.right)) + 4, edges[1]]];
        const obstacles = writing ? guards : [...guards, titleBox()].filter(Boolean);
        for (const [left, right] of sides) {
            if (right - left < widest) continue;
            frame(left, right);
            place(start);
            const [low, high] = [writing ? 0 : 4, floorOver([page])];
            for (let away = 0; away <= stage.clientHeight; away += 4) {
                const top = [start + away, start - away].find(at => at >= low && at <= high && !blocked(obstacles, at - start));
                if (top !== undefined) return void place(top);
            }
        }
        if (writing) return void bringNamesHome();
        for (const edge of ['left', 'right']) namesEl.style.removeProperty(edge);
        place(wanted);
        if (blocked(heading)) return;
        // With no clear place left, the initials move up instead.
        const badge = slots.find(slot => slot.dataset.bkFit === 'initials' && shown(slot));
        if (!badge) return;
        const size = Number.parseFloat(badge.style.getPropertyValue(HEAD_VARS[2])) || 0;
        const top = Math.min(...boxes().map(name => name.top)) - badge.getBoundingClientRect().top - size - 4;
        if (top >= 4) badge.style.setProperty(HEAD_VARS[1], `${Math.round(top)}px`);
    };

    const titleBox = () => {
        const title = plateEl?.querySelector('.bk-scene-title');
        return title && shown(title) ? title.getBoundingClientRect() : null;
    };

    const choosing = () => table?.dataset.bkPageKind === 'choices';

    const choicesOver = slot => {
        if (!choosing() || !shown(story)) return null;
        const [box, own] = [story.getBoundingClientRect(), slot.getBoundingClientRect()];
        return { left: box.left - own.left, right: box.right - own.left, top: box.top - own.top, bottom: box.bottom - own.top };
    };

    const titleLines = () => [...plateEl?.querySelectorAll('.bk-scene-title, .bk-scene-location') ?? []].filter(shown).flatMap(node => {
        const words = document.createRange();
        words.selectNodeContents(node);
        return [...words.getClientRects()];
    });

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
        y -= faceLift({ x, top: y, height: size }, choicesOver(slot), box.height);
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
        resetLabels();
        bringNamesHome();
        const kamige = root?.dataset.bkKind === 'kamige';
        const narrowPortrait = shortPortrait?.matches
            && stage.parentElement?.clientWidth <= 18 * parseFloat(getComputedStyle(document.documentElement).fontSize);
        markPlate(layout === 'nvl-overlay' || (kamige && ((phone && layout === 'storybook-folio') || narrowPortrait)));
        const bias = root?.dataset.bkSpriteBias || 'left';
        const grow = Number(root?.dataset.bkSpriteSize) || 1;
        // Initials and crests take a place, but only pictures share the size limit.
        const picturePair = present.length > 1;
        const duo = present.length + slots.filter(slot => slot.dataset.bkInitials && shown(slot)).length > 1 || slots[0]?.parentElement?.dataset.bkCrest === 'true';
        const waiting = picturePair && present.some(slot => !ready(slot.querySelector('img')));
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
            if (!ready(img) || waiting) {
                // The last picture stays until the next arrives.
                const placed = d.bkFit === 'head' && d.bkFitSig?.startsWith(`${layout}|${phone}|`) && d.bkFitSig.includes(`|${speaker}|`);
                if (!placed) d.bkFit = 'pending';
                continue;
            }
            if (!d.bkFit) d.bkFit = 'pending';
            const index = slot.classList.contains('bk-actor-secondary') ? 1 : 0;
            const r = slot.getBoundingClientRect();
            const p = plateEl?.isConnected && !plateEl.hidden ? plateEl.getBoundingClientRect() : null;
            const plate = p?.width && p.bottom - r.top < r.height / 2 ? { left: p.left - r.left, right: p.right - r.left, bottom: p.bottom - r.top } : null;
            const { info, head, bounds } = figureOf(slot, img, url, getArt());
            if (info.empty && typeof img.decode === 'function' && img.dataset?.bkDecodeWait !== url) {
                if (img.dataset) img.dataset.bkDecodeWait = url;
                const retry = () => { if (img.isConnected && img.src === url) schedule(); };
                img.decode().then(retry, retry);
                d.bkFit = 'pending';
                continue;
            }
            jobs.push({ slot, url, speaker, layout, phone, duo, picturePair, index, bias, grow, stageW: r.width, stageH: r.height, nw: info.nw, nh: info.nh, head, bounds, plate, rows: info.rows });
        }
        const aside = phone && root?.dataset.bkMode !== 'battle' && root?.dataset.bkFlow === 'pages' ? table?.querySelector('.bk-page[data-bk-active="true"] .bk-aside-box') : null;
        const asideTop = shown(aside) ? aside.getBoundingClientRect().top - stage.getBoundingClientRect().top : null;
        const facing = (fit, { slot, head, stageH }) => {
            let top = fit.top;
            if (asideTop !== null && fit.cutout && head) {
                const tall = Math.max(head.guess ? 1.25 : 0.85, head.chin ?? 0);
                top = Math.max(0, Math.min(top, asideTop - 8 - head.top * fit.height - fit.head * tall));
            }
            // Where the head sits, so mood marks land beside it.
            const at = fit.cutout && head ? [fit.left + head.cx * fit.width, top + head.top * fit.height, head.h * fit.height] : [fit.left + fit.width / 2, top + fit.height * 0.08, fit.width * 0.4];
            const over = choicesOver(slot);
            // A head estimated from the drawing's outline ends well above the real chin.
            const face = { x: at[0], top: at[1], height: at[2] * (fit.cutout && head ? (head.guess ? 1.25 : head.chin ?? 1) : 1) };
            return { top, at, over, face, lift: faceLift(face, over, stageH) };
        };
        let shade = 0;
        let fits = fitPair(jobs);
        // An enlarged pair whose eyes reach the choices keeps its usual size there.
        if (grow > 1 && duo && fits.some((fit, i) => {
            const { over, face, lift } = fit ? facing(fit, jobs[i]) : {};
            return lift && face.top - lift + 0.75 * face.height > over.top;
        })) {
            for (const job of jobs) job.grow = 1;
            fits = fitPair(jobs);
        }
        fits.forEach((fit, i) => {
            if (!fit) return;
            const { slot, url, speaker, index, stageW, stageH, bounds, plate } = jobs[i];
            const d = slot.dataset;
            const { top, at, over, face, lift } = facing(fit, jobs[i]);
            jobs[i].lift = lift;
            if (!phone && layout === 'standing-stage' && lift && face.top - lift + face.height > over.top) shade = Math.max(shade, Math.ceil(face.top - lift + 0.75 * face.height - over.top));
            const sig = [layout, phone, duo, picturePair, fit.pair, index, bias, jobs[i].grow, Math.round(stageW), Math.round(stageH), asideTop === null ? '' : Math.round(asideTop), url, speaker, plate && Object.values(plate).map(Math.round), lift].join('|');
            if (d.bkFitSig === sig && d.bkFit === 'head') return;
            const who = [layout, phone, speaker].join('|');
            const sprite = slot.querySelector('.bk-actor-sprite');
            const prior = sprite ? glides.get(sprite) : null;
            const moving = d.bkFit === 'head' && placed.get(slot) === who
                && (!d.bkFitSig.endsWith(`|${lift}`) || d.bkFitSig.split('|', 5).join('|') !== sig.split('|', 5).join('|') || prior?.playState === 'running');
            const from = moving && sprite?.style ? getComputedStyle(sprite).translate : '';
            if (moving) d.bkFitGlide = '';
            else delete d.bkFitGlide;
            [fit.left, top - lift, fit.width, fit.height].forEach((v, n) => slot.style.setProperty(VARS[n], `${v}px`));
            if (sprite?.style) {
                const to = `${fit.left}px ${top - lift}px`;
                const carried = from && from !== 'none' ? from : '';
                prior?.cancel();
                sprite.style.translate = to;
                if (carried && carried !== to && !calm() && typeof sprite.animate === 'function') {
                    const glide = sprite.animate([{ translate: carried }, { translate: to }], {
                        duration: 240,
                        easing: getComputedStyle(stage).getPropertyValue('--bk-ease').trim() || 'ease',
                    });
                    glides.set(sprite, glide);
                    const clear = () => { if (glides.get(sprite) === glide) glides.delete(sprite); };
                    glide.onfinish = () => { glide.cancel(); clear(); };
                    glide.oncancel = clear;
                }
            }
            at[1] -= lift;
            const foot = (fit.cutout ? bounds?.maxY ?? 1 : 1) * fit.height;
            const fade = Math.min(64, Math.max(0, top - lift + foot - (over?.top ?? 0)));
            if (lift) d.bkLifted = '';
            else delete d.bkLifted;
            slot.style.setProperty('--bk-foot', `${Math.round(foot)}px`);
            slot.style.setProperty('--bk-fade', `${Math.round(foot - fade)}px`);
            at.forEach((v, n) => slot.style.setProperty(HEAD_VARS[n], `${Math.round(v)}px`));
            d.bkCutout = String(fit.cutout);
            d.bkFitSig = sig;
            placed.set(slot, who);
            d.bkFit = 'head';
        });
        if (shade) story?.style.setProperty('--bk-shade', `${shade}px`);
        else story?.style.removeProperty('--bk-shade');
        for (const slot of slots) if (slot.dataset.bkInitials && shown(slot)) placeInitials(slot, { layout, phone, duo, bias });
        const shortTactical = narrowPortrait && kamige && layout === 'tactical-minimal' && root?.dataset.bkMode !== 'battle';
        const writing = narrowPortrait && kamige && table?.dataset.bkPhase === 'narrating';
        const phantomWriting = writing && layout === 'phantom-stage';
        const phantomPhone = phone && layout === 'phantom-stage' && root?.dataset.bkMode !== 'battle' && root?.dataset.bkFlow === 'pages';
        if (phantomPhone) {
            clearNames(jobs, writing);
            clearPaintedLabels(phantomWriting, true, jobs);
        } else if ((!shortTactical && !phantomWriting) || !clearPaintedLabels(phantomWriting, false, jobs)) clearNames(jobs, writing);
        const moveTiles = narrowPortrait && layout === 'casebook-column';
        clearPartyFaces(moveTiles ? jobs.filter(({ slot }) => slot.dataset.bkFit === 'head' && getComputedStyle(slot).visibility !== 'hidden').map(faceOf) : [], moveTiles);
        markFaces(jobs, phone, layout);
    };
    const schedule = () => {
        if (!frame) frame = requestAnimationFrame(measure);
    };
    const story = stage.parentElement?.querySelector('.bk-manuscript');
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => measure()) : null;
    observer?.observe(stage);
    for (const part of [plateEl, namesEl, partyPips, stage.querySelector('.bk-crest'), story]) if (part) observer?.observe(part);
    const looks = root && typeof MutationObserver === 'function' ? new MutationObserver(() => measure()) : null;
    looks?.observe(root, { attributes: true, attributeFilter: ['data-bk-layout', 'data-bk-sprite-bias', 'data-bk-sprite-size', 'style'] });
    if (table) looks?.observe(table, { attributes: true, subtree: true, attributeFilter: ['data-bk-phase', 'data-bk-page-kind', 'data-bk-active'] });
    const swaps = typeof MutationObserver === 'function' ? new MutationObserver(() => measure()) : null;
    for (const slot of slots) swaps?.observe(slot, { attributes: true, subtree: true, attributeFilter: ['src', 'hidden', 'data-bk-speaker', 'data-bk-solo'] });
    const finishFit = event => {
        const layout = root?.dataset.bkLayout;
        const phantomPagedPhone = layout === 'phantom-stage' && phoneQuery?.matches
            && root?.dataset.bkMode !== 'battle' && root?.dataset.bkFlow === 'pages';
        if (shortPortrait?.matches && (layout === 'tactical-minimal' || phantomPagedPhone)
            && /^(top|left|width|height|scale)$/.test(event.propertyName)) schedule();
    };
    for (const img of imgs) {
        img.addEventListener('load', measure);
        img.addEventListener('transitionend', finishFit);
    }
    measure();
    return Object.freeze({
        refit: schedule,
        destroy() {
            if (frame) cancelAnimationFrame(frame);
            frame = 0;
            observer?.disconnect();
            resetLabels();
            looks?.disconnect();
            swaps?.disconnect();
            for (const img of imgs) {
                img.removeEventListener('load', measure);
                img.removeEventListener('transitionend', finishFit);
            }
        },
    });
}
