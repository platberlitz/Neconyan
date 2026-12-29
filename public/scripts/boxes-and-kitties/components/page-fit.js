import { h } from '../ui.js';
import { speechText } from './bubble.js';

const BREAKS = [/(?<!\b(?:Mrs?|Ms|Dr|St))[.!?…]['’”")]*\s+(?![a-z])|\n+/g, /[,;:]['’”"]?\s+|\s*[\u2013\u2014]\s*|\s-\s/g, /(?<!\b(?:Mrs?|Ms|Dr|St)\.)\s+/g, /./gsu];

/**
 * Fit each part with `fits(part, index, last)`, cutting at a sentence end, a pause or a space.
 * `guess()` may tell how many characters of the text just tried have room; every cut is still tested.
 */
export function splitToFit(text, fits, live = false, wholeWords = false, guess = null) {
    const parts = [];
    let near = 0;
    const endsOf = (words, mark) => [...words.matchAll(mark)].map(m => m.index + m[0].length)
        .filter(at => at < words.length && (!wholeWords || /\s/.test(words[at - 1] + words[at])) && words.slice(0, at).trim());
    for (let from = 0; from < text.length;) {
        const rest = text.slice(from);
        const furthest = (mark) => {
            const ends = endsOf(rest, mark);
            let low = 0;
            let high = ends.length;
            // Start beside the likely cut and widen the search from there.
            let step = 1;
            let at = near ? Math.max(0, ends.filter(end => end <= near).length - 1) : high >> 1;
            while (low < high) {
                const room = fits(rest.slice(0, ends[at]).trim(), parts.length, false);
                if (room) low = at + 1;
                else high = at;
                at += room ? step : -step;
                step *= 2;
                if (!near || at < low || at >= high) at = (low + high) >> 1;
            }
            return ends[low - 1] || 0;
        };
        let end = rest.length;
        if (!fits(rest.trim(), parts.length, true)) {
            near = guess?.() || near;
            const firstCharacter = rest.match(/^\s*./su)?.[0].length || rest.length;
            const words = furthest(BREAKS[2]);
            if (wholeWords && !words) return [];
            const full = words || furthest(BREAKS[3]) || firstCharacter;
            // Whatever ends before the furthest word has room too.
            end = BREAKS.slice(0, 2).map(mark => endsOf(rest, mark).findLast(at => at <= full)).find(at => at > full / 2) || full;
            near = full;
        }
        parts.push({ from, text: rest.slice(0, end).trim() });
        from += end;
    }
    // Prefer whole sentences, but share the space if the only other option is a short last page.
    const [before, last] = parts.slice(-2);
    if (!live && last && last.text.length < before.text.length / 3) {
        const words = text.slice(before.from);
        const middle = at => Math.abs(at - words.length / 2);
        const n = parts.length - 2;
        for (const mark of BREAKS.slice(0, 3)) {
            const at = endsOf(words, mark).sort((a, b) => middle(a) - middle(b))
                .find(end => middle(end) < words.length / 4 && fits(words.slice(0, end).trim(), n, false) && fits(words.slice(end).trim(), n + 1, true));
            if (!at) continue;
            parts.splice(n, 2, { from: before.from, text: words.slice(0, at).trim() }, { from: before.from + at, text: words.slice(at).trim() });
            break;
        }
    }
    return parts;
}

/** A page on screen may be a rounded pixel over; a measuring copy may not, as that pixel is a card's border. */
const hasOverflow = (slide, slack = 1) => [slide, ...slide.querySelectorAll('.bk-aside-box')].some(box => box.scrollHeight - box.clientHeight > slack);

/** What was measured for each pager: reading a height lays the page out, and most of a turn has not changed since the last time. */
const MEASURED = new WeakMap();
let known = new Map();

/** Everything outside the page itself that can change how tall its contents are. */
function useMeasured(pager) {
    const table = pager.element.closest('.bk-table-view');
    const root = table?.closest('#bk-root');
    const boxes = [document.documentElement, document.body, root, table, pager.element].map(node => node?.cloneNode?.(false).outerHTML);
    const tight = table ? [...table.querySelectorAll('[data-bk-tight]')].map(node => `${node.className}:${node.dataset.bkTight}`) : [];
    // The page count, the music and the turn's phase change all the time and style nothing.
    const around = [...boxes, ...tight, globalThis.innerWidth, globalThis.innerHeight, document.styleSheets?.length].join('|')
        .replace(/ data-bk-(?:pages|audio[\w-]*|voice|phase|parked)="[^"]*"/g, '');
    if (!MEASURED.has(pager.track)) MEASURED.set(pager.track, new Map());
    const all = MEASURED.get(pager.track);
    known = all.get(around) ?? new Map();
    all.delete(around);
    all.set(around, known);
    if (all.size > 6) all.delete(all.keys().next().value);
    if (known.size > 1500) known.clear();
}

/** New fonts change every height. */
export const forgetMeasured = pager => MEASURED.delete(pager.track);

const keyOf = probe => `${probe.outerHTML}${[...probe.querySelectorAll('img')].map(img => `${img.naturalWidth}x${img.naturalHeight}`)}`;

function measured(probe) {
    if (typeof probe.outerHTML !== 'string') return { over: hasOverflow(probe, 0) };
    const key = keyOf(probe);
    let entry = known.get(key);
    if (!entry) known.set(key, entry = { over: hasOverflow(probe, 0) });
    return entry;
}

const overflows = probe => measured(probe).over;

/** Draws several versions of a page side by side: one layout answers for all of them. */
function measureTogether(probe, versions) {
    if (typeof probe.outerHTML !== 'string') return;
    const copies = versions().filter(copy => !known.has(keyOf(copy)));
    probe.after(...copies);
    copies.forEach(measured);
    copies.forEach(copy => copy.remove());
}

/** How many characters of an overflowing line have room, read from where its words were drawn. */
function roomFor(probe, words) {
    const entry = measured(probe);
    if (entry.room !== undefined || !document.createRange) return entry.room;
    const range = document.createRange();
    const bottom = at => {
        range.setStart(words, at);
        range.setEnd(words, at + 1);
        return range.getBoundingClientRect?.().bottom;
    };
    const length = words.nodeValue.length;
    const over = Math.max(...[probe, ...probe.querySelectorAll('.bk-aside-box')].map(box => box.scrollHeight - box.clientHeight));
    const limit = length ? bottom(length - 1) - over + 1 : NaN;
    let low = 0;
    let high = length;
    while (low < high) {
        const mid = (low + high) >> 1;
        if (bottom(mid) <= limit) low = mid + 1;
        else high = mid;
    }
    return entry.room = low;
}

const sliding = nodes => nodes.flatMap(node => [...node.querySelectorAll('.bk-bubble, .bk-plaque')]);

/** Only an important inline style outranks a running animation. */
const hold = parts => parts.forEach(part => part.style.setProperty('translate', 'none', 'important'));

function letGo(parts) {
    for (const part of parts) {
        part.style.removeProperty?.('translate');
        if (part.getAttribute('style') === '') part.removeAttribute('style');
    }
}

/** Measures a page at rest: a bubble or choice still sliding in reaches past the page's edge. */
export function atRest(slide, measure) {
    const parts = sliding([slide]);
    hold(parts);
    try {
        return measure(slide);
    } finally {
        letGo(parts);
    }
}

/** The lane as it will be once 'More below' has gone, which it does as soon as the words fit. Judged with the button in place, a page that would fit never gets the room. */
export function laneHeight(track) {
    const more = track.closest('.bk-story-pager')?.querySelector('.bk-more-below');
    if (!more || more.hidden) return track.clientHeight;
    more.style.position = 'absolute';
    const height = track.clientHeight;
    more.style.position = '';
    return height;
}

export const tooTall = slide => atRest(slide, () => slide.offsetHeight > laneHeight(slide.parentElement) + 1 || hasOverflow(slide));

/** The height of a page once the 'More below' button has gone: its own height plus the room the button takes, up to the lane it leaves. */
export function heightOf(slide) {
    const track = slide.parentElement;
    const lane = laneHeight(track);
    return Math.min(slide.clientHeight + (lane - track.clientHeight), lane);
}

function sizeProbe(slide, ceiling = Infinity) {
    // Fill the lane before measuring it: the previous page only describes its own contents.
    slide.append(h('div', { style: 'height:200vh' }));
    const height = Math.min(heightOf(slide), ceiling);
    // Test content against a fixed box without changing the layout of the whole table.
    // Its width keeps the fraction: a rounded one can hold a word that wraps on the real page.
    slide.style.cssText = `visibility:hidden;position:absolute;inset:0 auto auto 0;box-sizing:border-box;width:${slide.getBoundingClientRect().width}px;height:${Math.max(1, height)}px;min-height:0;max-height:none;contain:strict`;
    return height;
}

const RULING_PARTS = '.bk-roll-strip[open], .bk-die-line, .bk-ruling-free-action, .bk-roll-card, .bk-roll-chips, .bk-effects, .bk-callout-plaque';

/** An opened ruling taller than its page goes on over further pages, in its own order. Returns none when it fits. */
function splitRuling(ruling, inner, slide) {
    const show = part => {
        const own = inner.cloneNode(false);
        own.append(part);
        slide.replaceChildren(own);
        return own;
    };
    show(ruling);
    if (!overflows(slide)) return [];
    const items = [];
    const collect = (node, path) => {
        if (node !== ruling && !node.matches(RULING_PARTS)) return void items.push({ node, path });
        const kids = [...node.children];
        node.replaceChildren();
        for (const kid of kids) collect(kid, [...path, node]);
    };
    collect(ruling, []);
    const made = [];
    let shells;
    const begin = () => {
        const first = !made.length;
        shells = new Map();
        const root = first ? ruling : ruling.cloneNode(false);
        if (!first) root.classList.replace('bk-ruling', 'bk-ruling-more');
        shells.set(ruling, root);
        made.push({ node: show(root), first, count: 0 });
    };
    const add = ({ node, path }) => {
        const added = [];
        let into = shells.get(ruling);
        for (const part of path.slice(1)) {
            let shell = shells.get(part);
            if (!shell) {
                // Only the first page keeps the strip that opens and closes.
                const plain = !made.at(-1).first && part.matches('.bk-roll-strip');
                shell = made.at(-1).first ? part : plain ? h('div', { class: part.className }) : part.cloneNode(false);
                if (plain) shell.setAttribute('open', '');
                shells.set(part, shell);
                into.append(shell);
                added.push(part);
            }
            into = shell;
        }
        into.append(node);
        made.at(-1).count++;
        return () => {
            node.remove();
            made.at(-1).count--;
            for (const part of added.reverse()) {
                shells.get(part).remove();
                shells.delete(part);
            }
        };
    };
    begin();
    for (const item of items) {
        let undo = add(item);
        if (!overflows(slide)) continue;
        if (made.at(-1).count > 1) {
            undo();
            begin();
            undo = add(item);
            if (!overflows(slide)) continue;
        }
        const { node, path } = item;
        const text = node.childNodes.length === 1 && node.firstChild.nodeType === 3 ? node.textContent : '';
        const parts = text ? splitToFit(text, part => {
            node.firstChild.nodeValue = part;
            return !overflows(slide);
        }, false, true) : [];
        if (parts.length < 2) {
            if (text) node.firstChild.nodeValue = text;
            made.at(-1).tall = true;
            continue;
        }
        undo();
        parts.forEach((part, n) => {
            const own = node.cloneNode(true);
            own.firstChild.nodeValue = part.text;
            if (n) begin();
            add({ node: own, path });
        });
    }
    return made;
}

/** Lays out pages that never scroll: a longer one goes on over further pages. `draft` stops at the first page without room. */
export function fitPages(pages, pager, { reading, limit, draft = false } = {}) {
    const slide = h('div', { class: 'bk-page', style: 'visibility:hidden', dataset: { bkActive: 'true', bkPageKind: 'beat' } });
    // The Choices page may stand taller; it must not lend its height to the words.
    const open = pager.track.children[pager.index()];
    const place = open?.scrollTop;
    const table = pager.element.closest('.bk-table-view');
    const kind = table?.dataset.bkPageKind;
    if (table) table.dataset.bkPageKind = 'beat';
    if (open) open.dataset.bkActive = 'false';
    pager.track.append(slide);
    const height = Math.max(1, sizeProbe(slide, limit));
    useMeasured(pager);
    let placed = null;
    function fit(page) {
        slide.classList.remove('bk-page--tight', 'bk-page--bare', 'bk-page--low', 'bk-page--least');
        const { node, beat, at: [i, offset] } = page;
        const ruling = [...node.children].find(kid => kid.matches('.bk-ruling'));
        if (ruling?.querySelector('.bk-roll-strip[open], .bk-callout-plaque')) {
            const next = ruling.nextSibling;
            const made = splitRuling(ruling, node, slide);
            placed = null;
            if (!made.length) node.insertBefore(ruling, next);
            else {
                const parts = made.map((part, n) => ({ ...page, at: [i, n / 1000 - 1], node: part.node, ...(part.tall ? { className: 'bk-page--full-content' } : {}) }));
                return node.children.length ? [...parts, ...fit(page)] : parts;
            }
        }
        const kids = [...node.children];
        const story = kids.filter(kid => kid.matches('.bk-bubble, .bk-aside-box, .bk-talk-act'));
        const main = story.at(-1);
        const line = main?.querySelector('.bk-spoken-line, .bk-talk-act > span, .bk-bubble-report-what, .bk-bubble-report-detail') || main?.querySelector('.bk-bubble-text');
        if (!line?.firstChild) {
            slide.replaceChildren(node);
            return [overflows(slide) ? { ...page, className: 'bk-page--full-content' } : page];
        }
        // A line still being written may show only its last part here; the beat holds all of it.
        const speech = !page.verbatim && (beat?.kind === 'spoken' || beat?.tag === 'say' || beat?.tag === 'player');
        const { text, wrap } = speech ? speechText(beat.text) : { text: page.live ? beat.text : line.textContent };
        const whole = page;
        const badge = h('span', { class: 'bk-bubble-part bk-num', text: page.count || '1/2' });
        const put = (part, list) => {
            line.firstChild.nodeValue = wrap && part ? `‘${part}’` : part;
            if (placed !== list) node.replaceChildren(...list);
            if (slide.firstChild !== node) slide.replaceChildren(node);
            placed = list;
        };
        const fits = (part, list) => {
            put(part, list);
            return !overflows(slide);
        };
        const room = () => (roomFor(slide, line.firstChild) || 0) - (wrap ? 1 : 0);
        main.querySelector('.bk-bubble-part')?.remove();
        if (beat) beat.from = 0;
        const keepFrom = page.kind === 'talk' && reading?.[0] === i ? reading[1] - offset : 0;
        const keepBreak = keepFrom > 0 && keepFrom < text.length;
        if (fits(text, kids) && !keepBreak) return [page];
        const context = main.matches('.bk-aside-box') && story.find(kid => kid.matches('.bk-bubble--context'));
        if (context) {
            // The line it answers has had its own page: the reminder shows only where there is room for both.
            context.remove();
            return fit(page);
        }
        const report = main.querySelector('.bk-bubble-report');
        const detail = report?.querySelector('.bk-bubble-report-detail');
        if (detail && detail !== line) {
            const next = node.cloneNode(false);
            const continued = main.cloneNode(true);
            const nextReport = continued.querySelector('.bk-bubble-report');
            nextReport.replaceChildren(detail);
            next.append(continued, ...kids.slice(kids.indexOf(main) + 1));
            const extra = { ...page, node: next, at: [i, text.length + 1], beat: { ...beat, text: detail.textContent } };
            return [...fit(page), ...fit(extra)];
        }
        const before = kids.slice(0, kids.indexOf(story[0]));
        const after = kids.slice(kids.indexOf(main) + 1);
        const head = main.querySelector('.bk-bubble-head');
        if (head) head.append(badge);
        else if (beat?.tag === 'narrate') line.before(badge);
        const sample = [...(text.match(/^\S+/)?.[0] || '')].slice(0, 8).join('');
        if (sample && !fits(sample, story)) {
            let className = 'bk-page--tight';
            slide.classList.add(className);
            // The words come before the role and the mood, which screen readers still hear, and then before the room around the name.
            for (const step of head ? ['bk-page--bare', 'bk-page--low', 'bk-page--least'] : []) {
                if (fits(sample, story)) break;
                className += ` ${step}`;
                slide.classList.add(step);
            }
            if (!fits(sample, story)) {
                // If even the first word cannot fit, do not make a page for every character.
                badge.remove();
                put(text, kids);
                return [{ ...page, className: `${className} bk-page--full-content` }];
            }
            page = { ...page, className };
        }
        const split = lead => {
            const first = [...lead, ...story];
            const divide = (value, start = 0) => splitToFit(value, (part, n) => fits(part, start || n || !lead.length ? story : first), page.live, false, room);
            if (!keepBreak) return divide(text);
            return [...divide(text.slice(0, keepFrom)), ...divide(text.slice(keepFrom), keepFrom)
                .map(part => ({ ...part, from: part.from + keepFrom }))];
        };
        let lead = text ? before : [];
        let parts = text ? split(lead) : [{ from: 0, text }];
        // What comes before the words leaves room for a whole sentence, or takes a page of its own.
        if (lead.length && !/[.!?…]['’”")]*$/.test(parts[0].text)) parts = split(lead = []);
        // A longer count such as '10/10' can wrap the heading, so the words are laid out again beside it.
        const count = `${parts.length}/${parts.length}`;
        if (parts.length > 1 && count.length > badge.textContent.length) {
            const headed = head?.offsetHeight;
            badge.textContent = count;
            if (!head || head.offsetHeight !== headed) {
                put(text, kids);
                placed = null;
                return fit({ ...whole, count });
            }
        }
        const last = parts.at(-1);
        if (parts.length < 2) badge.remove();
        const tail = !after.some(kid => kid.childNodes.length) || fits(last.text, [...(parts.length > 1 ? [] : lead), ...story, ...after]) ? after : [];
        const extra = (list, from) => {
            if (!list.length) return [];
            const own = node.cloneNode(false);
            own.append(...list);
            slide.replaceChildren(own);
            return [{ ...page, at: [i, offset + from], node: own, ...(overflows(slide) ? { className: 'bk-page--full-content' } : {}) }];
        };
        const made = parts.map((part, n) => {
            badge.textContent = `${n + 1}/${parts.length}`;
            put(part.text, story);
            placed = null;
            const own = part === last ? node : node.cloneNode(true);
            if (own !== node) own.querySelector('.bk-live-caret')?.remove();
            if (!n) own.prepend(...lead);
            if (part === last) own.append(...tail);
            return { ...page, at: [i, offset + part.from], node: own, beat: beat && (page.live && own === node ? Object.assign(beat, { from: part.from }) : { ...beat, text: part.text }) };
        });
        return [...(lead === before ? [] : extra(before, -1)), ...made, ...(tail === after ? [] : extra(after, text.length))];
    }
    const bubbles = sliding(pages.map(page => page.node));
    const made = [];
    hold(bubbles);
    try {
        for (const page of pages) {
            made.push(...fit(page));
            if (draft && made.some(part => part.className?.includes('bk-page--full-content'))) break;
        }
        return { pages: made, measured: height };
    } finally {
        slide.remove();
        letGo([...bubbles, ...sliding(made.map(page => page.node))]);
        if (table) table.dataset.bkPageKind = kind;
        if (open) {
            open.dataset.bkActive = 'true';
            open.scrollTop = place;
        }
    }
}

/** Groups live controls into pages, measuring copies and putting the original controls back before each reflow. */
export function fitControls(pages, pager) {
    const table = pager.element.closest('.bk-table-view');
    const kind = table?.dataset.bkPageKind;
    const open = pager.track.children[pager.index()];
    const probe = h('div', { class: 'bk-page bk-page--choices', style: 'visibility:hidden', dataset: { bkActive: 'true', bkPageKind: 'choices' } });
    if (table) table.dataset.bkPageKind = 'choices';
    if (open) open.dataset.bkActive = 'false';
    pager.track.append(probe);
    sizeProbe(probe);
    useMeasured(pager);
    const undo = [];
    const branches = '.bk-page-choices, .bk-choices, .bk-talk, .bk-talk-lines, .bk-talk-actions, .bk-plaques, .bk-talk-row, .bk-lead-routes, .bk-encounter, .bk-reroll-row, .bk-scene-choices';
    const settled = node => {
        for (const choice of node.querySelectorAll('.bk-choices[data-bk-fresh]')) choice.removeAttribute('data-bk-fresh');
        return node;
    };
    const fits = node => {
        if (probe.firstChild !== node) probe.replaceChildren(settled(node));
        return !overflows(probe);
    };
    /** Odds move below the words of a choice when a word would otherwise break beside them. */
    function stackOdds(node) {
        const plaques = [...node.querySelectorAll('.bk-plaque')];
        const beside = '.bk-odds, .bk-locked';
        if (typeof probe.outerHTML !== 'string' || !plaques.some(plaque => plaque.querySelector(beside))) return;
        const copy = probe.cloneNode(false);
        copy.append(settled(node.cloneNode(true)));
        const labels = [...copy.querySelectorAll('.bk-plaque')].map(plaque => plaque.querySelector(beside) && plaque.querySelector('.bk-plaque-text'));
        for (const label of labels) if (label) label.style.overflowWrap = 'normal';
        const key = keyOf(copy);
        let entry = known.get(key);
        if (!entry) {
            probe.after(copy);
            known.set(key, entry = { broken: labels.map(label => Boolean(label && label.scrollWidth > label.clientWidth + 1)) });
            copy.remove();
        }
        plaques.forEach((plaque, i) => {
            if (!entry.broken[i]) return;
            plaque.dataset.bkStacked = '';
            undo.push(() => delete plaque.dataset.bkStacked);
        });
    }
    function paginate(page) {
        stackOdds(page.node);
        if (fits(page.node.cloneNode(true))) return [page];
        const pieces = [];
        function visit(node, path) {
            if (!node.matches(branches) || !node.childElementCount) {
                pieces.push({ node, path });
                return;
            }
            const children = [...node.children];
            undo.push(() => node.replaceChildren(...children));
            for (const child of children) visit(child, [...path, node]);
        }
        visit(page.node, []);
        function build(group, live, used = new Set()) {
            const copies = new Map();
            for (const { node, path } of group) {
                let parent = null;
                for (const source of path) {
                    if (!copies.has(source)) {
                        const original = live && !used.has(source);
                        const copy = original ? source : source.cloneNode(false);
                        if (original) { copy.replaceChildren(); used.add(source); } else copy.removeAttribute('id');
                        parent?.append(copy);
                        copies.set(source, copy);
                    }
                    parent = copies.get(source);
                }
                parent.append(live ? node : node.cloneNode(true));
            }
            return copies.get(page.node);
        }
        if (!pieces[0]?.path.length) return [{ ...page, className: `${page.className} bk-page--full-content` }];
        // A page rarely holds more than four of these, so every likely page is measured in one go.
        probe.replaceChildren();
        const version = (group, tight) => {
            const copy = probe.cloneNode(false);
            copy.classList.toggle('bk-page--tight', tight);
            copy.append(settled(build(group, false)));
            return copy;
        };
        measureTogether(probe, () => pieces.flatMap((piece, at) => [
            ...[1, 2, 3, 4].filter(count => at + count <= pieces.length).map(count => version(pieces.slice(at, at + count), false)),
            version([piece], true),
        ]));
        const groups = [];
        const tight = new Set();
        let group = [];
        for (const piece of pieces) {
            probe.classList.toggle('bk-page--tight', tight.has(group));
            if (fits(build([...group, piece], false))) {
                group.push(piece);
                continue;
            }
            if (group.length) groups.push(group);
            group = [piece];
            probe.classList.remove('bk-page--tight');
            if (fits(build(group, false))) continue;
            probe.classList.add('bk-page--tight');
            tight.add(group);
            if (fits(build(group, false))) continue;
            const plain = piece.node.matches('p');
            const selector = plain ? 'p' : piece.node.querySelector('.bk-plaque-text > span') ? '.bk-plaque-text > span' : '.bk-plaque-text';
            const label = plain ? piece.node : piece.node.querySelector(selector);
            if (!label || label.childNodes.length !== 1 || label.firstChild.nodeType !== 3) continue;
            // A single unusually long choice is read over several pages. The original button is on its last page.
            const text = label.textContent;
            const copy = build(group, false);
            const copyLabel = copy.querySelector(selector);
            const caption = node => h('p', { class: 'bk-plaque bk-choice-continuation' }, [node]);
            const words = part => plain ? h('p', { class: piece.node.className, text: part })
                : caption(h('span', { class: 'bk-plaque-text', text: part }));
            const asPage = node => build([{ node, path: piece.path }], false);
            const continuationProbe = asPage(words(text));
            const continuationLabel = continuationProbe.querySelector(plain ? 'p' : '.bk-choice-continuation .bk-plaque-text');
            const fitsContinuation = part => {
                continuationLabel.firstChild.nodeValue = part;
                return fits(continuationProbe);
            };
            const divide = () => splitToFit(text, (part, _index, last) => {
                if (!last) return fitsContinuation(part);
                copyLabel.firstChild.nodeValue = part;
                return fits(copy);
            }, false, true, () => roomFor(probe, copyLabel.firstChild));
            let parts = divide();
            // The costs and then the odds of a choice take pages of their own when they leave its words no room.
            const apart = [];
            for (const detail of plain ? [] : ['.bk-plaque-meta', '.bk-odds']) {
                if (parts.length > (apart.length ? 0 : 1)) break;
                const found = piece.node.querySelector(detail);
                if (!found) continue;
                copy.querySelector(detail).remove();
                if (found.textContent) apart.unshift(found);
                parts = divide();
            }
            // Without room for a word, keep the whole control on its own page.
            if (parts.length < (apart.length ? 1 : 2)) continue;
            const name = piece.node.getAttribute('aria-label');
            if (!name && !plain) piece.node.setAttribute('aria-label', [text, ...apart.map(detail => detail.textContent)].filter(Boolean).join('. '));
            const holder = apart[0]?.parentElement;
            const held = holder ? [...holder.children] : [];
            undo.push(() => {
                holder?.replaceChildren(...held);
                label.textContent = text;
                if (name === null) piece.node.removeAttribute('aria-label');
                else piece.node.setAttribute('aria-label', name);
            });
            const before = apart.flatMap(detail => {
                const whole = caption(detail.cloneNode(true));
                const split = fits(asPage(whole)) ? [] : splitToFit(detail.textContent, fitsContinuation, false, true);
                return split.length ? split.map(part => words(part.text)) : [whole];
            });
            before.push(...parts.slice(0, -1).map(part => words(part.text)));
            for (const detail of apart) detail.remove();
            for (const node of before) {
                const continuation = [{ node, path: piece.path }];
                tight.add(continuation);
                groups.push(continuation);
            }
            label.textContent = parts.at(-1).text;
        }
        if (group.length) groups.push(group);
        const used = new Set();
        return groups.map(items => {
            probe.classList.toggle('bk-page--tight', tight.has(items));
            let className = tight.has(items) ? `${page.className} bk-page--tight` : page.className;
            if (!fits(build(items, false))) className += ' bk-page--full-content';
            return { ...page, className, node: build(items, true, used) };
        });
    }
    try {
        return { pages: pages.flatMap(paginate), restore: () => undo.reverse().forEach(fn => fn()) };
    } finally {
        probe.remove();
        if (open) open.dataset.bkActive = 'true';
        if (table) table.dataset.bkPageKind = kind;
    }
}
