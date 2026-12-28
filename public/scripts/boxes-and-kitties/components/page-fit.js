import { h } from '../ui.js';
import { renderBubble, speechText } from './bubble.js';

const BREAKS = [/(?<!\b(?:Mrs?|Ms|Dr|St))[.!?…]['’”")]*\s+(?![a-z])|\n+/g, /[,;:]['’”"]?\s+|\s*[\u2013\u2014]\s*|\s-\s/g, /(?<!\b(?:Mrs?|Ms|Dr|St)\.)\s+/g, /./gsu];

/** The fewest parts `fits(part, index)` takes: cut at a sentence end, else a pause or a space, whichever fills the page. */
export function splitToFit(text, fits, live = false, wholeWords = false) {
    const parts = [];
    const endsOf = (words, mark) => [...words.matchAll(mark)].map(m => m.index + m[0].length)
        .filter(at => at < words.length && (!wholeWords || /\s/.test(words[at - 1] + words[at])) && words.slice(0, at).trim());
    for (let from = 0; from < text.length;) {
        const rest = text.slice(from);
        const furthest = (mark) => {
            const ends = endsOf(rest, mark);
            let low = 0;
            let high = ends.length;
            while (low < high) {
                const mid = (low + high) >> 1;
                if (fits(rest.slice(0, ends[mid]).trim(), parts.length)) low = mid + 1;
                else high = mid;
            }
            return ends[low - 1] || 0;
        };
        let end = rest.length;
        if (!fits(rest.trim(), parts.length)) {
            const firstCharacter = rest.match(/^\s*./su)?.[0].length || rest.length;
            const words = furthest(BREAKS[2]);
            if (wholeWords && !words) return [];
            const full = words || furthest(BREAKS[3]) || firstCharacter;
            end = [furthest(BREAKS[0]), furthest(BREAKS[1])].find(at => at > full / 2) || full;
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
                .find(end => middle(end) < words.length / 4 && fits(words.slice(0, end).trim(), n) && fits(words.slice(end).trim(), n + 1));
            if (!at) continue;
            parts.splice(n, 2, { from: before.from, text: words.slice(0, at).trim() }, { from: before.from + at, text: words.slice(at).trim() });
            break;
        }
    }
    return parts;
}

const hasOverflow = slide => [slide, ...slide.querySelectorAll('.bk-aside-box')].some(box => box.scrollHeight - box.clientHeight > 1);

/** Measures a page at rest: a bubble or choice still sliding in reaches past the page's edge. */
export function atRest(slide, measure) {
    slide.dataset.bkMeasure = '';
    const result = measure(slide);
    delete slide.dataset.bkMeasure;
    return result;
}

export const tooTall = slide => atRest(slide, () => slide.offsetHeight > slide.parentElement.clientHeight + 1 || hasOverflow(slide));

/** The height of a page without the 'More below' button, which goes once the words fit. */
export function heightOf(slide) {
    const more = slide.closest('.bk-story-pager').querySelector('.bk-more-below');
    if (more) more.style.position = 'absolute';
    const height = Math.min(slide.clientHeight, slide.parentElement.clientHeight);
    if (more) more.style.position = '';
    return height;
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
    if (!hasOverflow(slide)) return [];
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
        if (!hasOverflow(slide)) continue;
        if (made.at(-1).count > 1) {
            undo();
            begin();
            undo = add(item);
            if (!hasOverflow(slide)) continue;
        }
        const { node, path } = item;
        const text = node.childNodes.length === 1 && node.firstChild.nodeType === 3 ? node.textContent : '';
        const parts = text ? splitToFit(text, part => {
            node.firstChild.nodeValue = part;
            return !hasOverflow(slide);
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

/** Lays out pages that never scroll: a longer one goes on over further pages. */
export function fitPages(pages, pager, { reading, limit } = {}) {
    const slide = h('div', { class: 'bk-page', style: 'visibility:hidden', dataset: { bkActive: 'true', bkPageKind: 'beat', bkMeasure: '' } });
    // The Choices page may stand taller; it must not lend its height to the words.
    const open = pager.track.children[pager.index()];
    const place = open?.scrollTop;
    const table = pager.element.closest('.bk-table-view');
    const kind = table?.dataset.bkPageKind;
    if (table) table.dataset.bkPageKind = 'beat';
    if (open) open.dataset.bkActive = 'false';
    pager.track.append(slide);
    const height = Math.max(1, sizeProbe(slide, limit));
    let placed = null;
    function fit(page) {
        slide.classList.remove('bk-page--tight');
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
            return [hasOverflow(slide) ? { ...page, className: 'bk-page--full-content' } : page];
        }
        // A line still being written may show only its last part here; the beat holds all of it.
        const speech = !page.verbatim && (beat?.kind === 'spoken' || beat?.tag === 'say' || beat?.tag === 'player');
        const { text, wrap } = speech ? speechText(beat.text) : { text: page.live ? beat.text : line.textContent };
        const badge = h('span', { class: 'bk-bubble-part bk-num', text: '1/2' });
        const fits = (part, list) => {
            line.firstChild.nodeValue = wrap && part ? `‘${part}’` : part;
            if (placed !== list) node.replaceChildren(...list);
            if (slide.firstChild !== node) slide.replaceChildren(node);
            placed = list;
            return !hasOverflow(slide);
        };
        main.querySelector('.bk-bubble-part')?.remove();
        if (beat) beat.from = 0;
        const keepFrom = page.kind === 'talk' && reading?.[0] === i ? reading[1] - offset : 0;
        const keepBreak = keepFrom > 0 && keepFrom < text.length;
        if (fits(text, kids) && !keepBreak) return [page];
        const context = main.matches('.bk-aside-box') && story.find(kid => kid.matches('.bk-bubble--context'));
        if (context) {
            const contextBeat = { ...page.contextBeat };
            context.remove();
            const contextBubble = renderBubble(contextBeat, { kittyless: page.kittyless });
            contextBubble.dataset.bkContext = 'true';
            const next = h('div', { class: 'bk-page-inner bk-entry', 'data-i18n-ignore': 'true' }, [
                contextBubble, ...kids.slice(kids.indexOf(main) + 1),
            ]);
            return [...fit(page), ...fit({ ...page, beat: contextBeat, live: false, node: next, at: [i, offset + text.length + 1] })];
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
            slide.classList.add('bk-page--tight');
            if (!fits(sample, story)) {
                // If even the first word cannot fit, do not make a page for every character.
                badge.remove();
                fits(text, kids);
                return [{ ...page, className: 'bk-page--tight bk-page--full-content' }];
            }
            page = { ...page, className: 'bk-page--tight' };
        }
        const split = lead => {
            const first = [...lead, ...story];
            const divide = (value, start = 0) => splitToFit(value, (part, n) => fits(part, start || n || !lead.length ? story : first), page.live);
            if (!keepBreak) return divide(text);
            return [...divide(text.slice(0, keepFrom)), ...divide(text.slice(keepFrom), keepFrom)
                .map(part => ({ ...part, from: part.from + keepFrom }))];
        };
        let lead = text ? before : [];
        let parts = text ? split(lead) : [{ from: 0, text }];
        // What comes before the words leaves room for a whole sentence, or takes a page of its own.
        if (lead.length && !/[.!?…]['’”")]*$/.test(parts[0].text)) parts = split(lead = []);
        const last = parts.at(-1);
        if (parts.length < 2) badge.remove();
        const tail = !after.some(kid => kid.childNodes.length) || fits(last.text, [...(parts.length > 1 ? [] : lead), ...story, ...after]) ? after : [];
        const extra = (list, from) => {
            if (!list.length) return [];
            const own = node.cloneNode(false);
            own.append(...list);
            slide.replaceChildren(own);
            return [{ ...page, at: [i, offset + from], node: own, ...(hasOverflow(slide) ? { className: 'bk-page--full-content' } : {}) }];
        };
        const made = parts.map((part, n) => {
            badge.textContent = `${n + 1}/${parts.length}`;
            fits(part.text, story);
            placed = null;
            const own = part === last ? node : node.cloneNode(true);
            if (own !== node) own.querySelector('.bk-live-caret')?.remove();
            if (!n) own.prepend(...lead);
            if (part === last) own.append(...tail);
            return { ...page, at: [i, offset + part.from], node: own, beat: beat && (page.live && own === node ? Object.assign(beat, { from: part.from }) : { ...beat, text: part.text }) };
        });
        return [...(lead === before ? [] : extra(before, -1)), ...made, ...(tail === after ? [] : extra(after, text.length))];
    }
    try {
        return { pages: pages.flatMap(fit), measured: height };
    } finally {
        slide.remove();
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
    const kind = table.dataset.bkPageKind;
    const open = pager.track.children[pager.index()];
    const probe = h('div', { class: 'bk-page bk-page--choices', style: 'visibility:hidden', dataset: { bkActive: 'true', bkPageKind: 'choices', bkMeasure: '' } });
    table.dataset.bkPageKind = 'choices';
    if (open) open.dataset.bkActive = 'false';
    pager.track.append(probe);
    sizeProbe(probe);
    const undo = [];
    const branches = '.bk-page-choices, .bk-choices, .bk-talk, .bk-talk-lines, .bk-talk-actions, .bk-plaques, .bk-talk-row, .bk-lead-routes, .bk-encounter, .bk-reroll-row, .bk-scene-choices';
    const fits = node => {
        if (probe.firstChild !== node) {
            for (const choice of node.querySelectorAll('.bk-choices[data-bk-fresh]')) choice.removeAttribute('data-bk-fresh');
            probe.replaceChildren(node);
        }
        return !hasOverflow(probe);
    };
    function paginate(page) {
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
            const divide = () => splitToFit(text, part => {
                copyLabel.firstChild.nodeValue = part;
                return fits(copy);
            }, false, true);
            let parts = divide();
            // The odds and costs of a choice take a page of their own when they leave its words no room.
            const meta = parts.length < 2 && !plain ? piece.node.querySelector('.bk-plaque-meta') : null;
            if (meta) {
                copy.querySelector('.bk-plaque-meta').remove();
                parts = divide();
            }
            // Without room for a word, keep the whole control on its own page.
            if (parts.length < (meta ? 1 : 2)) continue;
            const name = piece.node.getAttribute('aria-label');
            if (!name && !plain) piece.node.setAttribute('aria-label', [text, meta?.textContent].filter(Boolean).join('. '));
            const holder = meta?.parentElement;
            const held = holder ? [...holder.children] : [];
            undo.push(() => {
                holder?.replaceChildren(...held);
                label.textContent = text;
                if (name === null) piece.node.removeAttribute('aria-label');
                else piece.node.setAttribute('aria-label', name);
            });
            const before = parts.slice(0, -1).map(part => plain
                ? h('p', { class: piece.node.className, text: part.text })
                : h('p', { class: 'bk-plaque bk-choice-continuation' }, [h('span', { class: 'bk-plaque-text', text: part.text })]));
            if (meta) {
                meta.remove();
                before.unshift(h('p', { class: 'bk-plaque bk-choice-continuation' }, [meta.cloneNode(true)]));
            }
            for (const caption of before) {
                const continuation = [{ node: caption, path: piece.path }];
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
        table.dataset.bkPageKind = kind;
    }
}
