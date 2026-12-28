import { h } from '../ui.js';
import { speechText } from './bubble.js';

const BREAKS = [/(?<!\b(?:Mrs?|Ms|Dr|St))[.!?…]['’”")]*\s+(?![a-z])|\n+/g, /[,;:]['’”"]?\s+|\s*[\u2013\u2014]\s*|\s-\s/g, /(?<!\b(?:Mrs?|Ms|Dr|St)\.)\s+/g, /./gsu];

/** The fewest parts `fits(part, index)` takes: cut at a sentence end, else a pause or a space, whichever fills the page. */
export function splitToFit(text, fits, live = false) {
    const parts = [];
    const endsOf = (words, mark) => [...words.matchAll(mark)].map(m => m.index + m[0].length).filter(at => at < words.length && words.slice(0, at).trim());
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
            const full = furthest(BREAKS[2]) || furthest(BREAKS[3]) || firstCharacter;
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
export const tooTall = slide => slide.offsetHeight > slide.parentElement.clientHeight + 1 || hasOverflow(slide);

/** The height of a page without the 'More below' button, which goes once the words fit. */
export function heightOf(slide) {
    const more = slide.closest('.bk-story-pager').querySelector('.bk-more-below');
    if (more) more.style.position = 'absolute';
    const height = Math.min(slide.clientHeight, slide.parentElement.clientHeight);
    if (more) more.style.position = '';
    return height;
}

/** Lays out pages that never scroll: a longer one goes on over further pages. */
export function fitPages(pages, pager, room) {
    const slide = h('div', { class: 'bk-page', style: 'visibility:hidden', dataset: { bkActive: 'true', bkPageKind: 'beat' } });
    // The Choices page may stand taller; it must not lend its height to the words.
    const open = pager.track.children[pager.index()];
    const place = open?.scrollTop;
    const table = pager.element.closest('.bk-table-view');
    const kind = table?.dataset.bkPageKind;
    if (table) table.dataset.bkPageKind = 'beat';
    if (open) open.dataset.bkActive = 'false';
    pager.track.append(slide);
    // A battle page has no height of its own to keep to; any other is as tall as it gets when overfull.
    let height = getComputedStyle(slide).maxHeight === 'none' && Math.max(slide.clientHeight, innerHeight * 0.35);
    slide.append(h('div', { style: 'height:200vh' }));
    const available = heightOf(slide);
    height = Math.max(1, Math.min(height || available, available, room));
    // Cut off from the page around it, a try costs a fraction of a millisecond instead of a new layout of the whole table.
    slide.style.cssText = `visibility:hidden;position:absolute;inset:0 auto auto 0;box-sizing:border-box;width:${slide.offsetWidth}px;height:${height}px;min-height:0;max-height:none;contain:strict`;
    let placed = null;
    function fit(page) {
        const { node, beat, at: [i, offset] } = page;
        const kids = [...node.children];
        const story = kids.filter(kid => kid.matches('.bk-bubble, .bk-aside-box, .bk-talk-act'));
        const main = story.at(-1);
        const line = main?.querySelector('.bk-spoken-line, .bk-talk-act > span, .bk-bubble-report-what, .bk-bubble-report-detail') || main?.querySelector('.bk-bubble-text');
        if (!line?.firstChild) {
            slide.replaceChildren(node);
            return [hasOverflow(slide) ? { ...page, className: 'bk-page--full-content' } : page];
        }
        const speech = !page.verbatim && (beat?.kind === 'spoken' || beat?.tag === 'say' || beat?.tag === 'player');
        const { text, wrap } = speech ? speechText(beat.text) : { text: line.textContent };
        const badge = h('span', { class: 'bk-bubble-part bk-num', text: '1/2' });
        const fits = (part, list) => {
            line.firstChild.nodeValue = wrap ? `‘${part}’` : part;
            if (placed !== list) node.replaceChildren(...list);
            if (slide.firstChild !== node) slide.replaceChildren(node);
            placed = list;
            return !hasOverflow(slide);
        };
        main.querySelector('.bk-bubble-part')?.remove();
        if (beat) beat.from = 0;
        if (fits(text, kids)) return [page];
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
        if (text && !fits([...text][0], story)) {
            // There is no room for any text. Give this content the full sheet.
            badge.remove();
            fits(text, kids);
            return [{ ...page, className: 'bk-page--full-content' }];
        }
        const split = lead => { const first = [...lead, ...story]; return splitToFit(text, (part, n) => fits(part, n || !lead.length ? story : first), page.live); };
        let lead = before;
        let parts = split(lead);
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
    const fitted = pages.flatMap(fit);
    slide.remove();
    if (table) table.dataset.bkPageKind = kind;
    if (open) {
        open.dataset.bkActive = 'true';
        open.scrollTop = place;
    }
    return { pages: fitted, measured: height };
}

/** Test conversation controls with their own page rules, without moving a live button or field. */
export function fitTalkControls(pages, pager, arrange) {
    const probe = h('div', { class: 'bk-page bk-page--choices', style: 'visibility:hidden;position:absolute;inset-inline:0', dataset: { bkActive: 'true', bkPageKind: 'choices' } });
    pager.track.append(probe);
    function fits(node) {
        probe.replaceChildren(node.cloneNode(true));
        return !hasOverflow(probe);
    }
    try {
        return arrange(fits, pages).map(page => fits(page.node) ? page : { ...page, className: `${page.className} bk-page--full-content` });
    } finally {
        probe.remove();
    }
}
