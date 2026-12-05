/**
 * Offsets in the passage as the reader sees it → offsets in the stored message text.
 * Pure helpers: no host, no DOM.
 *
 * A message is stored as `raw` (`message.mes`, markdown and macros intact). The page
 * shows it as `live`: the text of `.mes_text`, decorations included. Rendering the raw
 * text once more without decorations gives `plain`. Each pair is aligned character by
 * character, so a selection made on the page can be replaced in the stored text without
 * touching the formatting around it.
 */

const ANCHOR = 6;
const MAX_SKIP = 4000;
const FORMATTING = ['*', '_', '~', '`'];

function findWithin(text, needle, from, limit) {
    const found = text.indexOf(needle, from);
    return found >= 0 && found < limit ? found : -1;
}

/** The cheapest way past a mismatch: raw characters dropped, shown characters added, or one of each. */
function resync(reference, i, derived, j) {
    const fromReference = reference.slice(i, i + ANCHOR);
    const fromDerived = derived.slice(j, j + ANCHOR);
    const skipDerived = fromReference.length >= 2 ? findWithin(derived, fromReference, j + 1, j + MAX_SKIP) : -1;
    const skipReference = fromDerived.length >= 2 ? findWithin(reference, fromDerived, i + 1, i + MAX_SKIP) : -1;
    const added = skipDerived < 0 ? Infinity : skipDerived - j;
    const dropped = skipReference < 0 ? Infinity : skipReference - i;
    if (dropped === Infinity && added === Infinity) {
        // A swapped character (a straight quote shown as a curly one): both texts carry on alike.
        const alike = reference[i + 1] === derived[j + 1] && reference[i + 2] === derived[j + 2];
        return alike ? { reference: 1, derived: 1 } : { reference: 1, derived: 0 };
    }
    return dropped <= added ? { reference: dropped, derived: 0 } : { reference: 0, derived: added };
}

/**
 * Pairs every character of `derived` with the character of `reference` it was copied from,
 * or -1 when it has none (markdown removed, a macro expanded, a decoration added).
 * @returns {Int32Array}
 */
export function alignText(reference, derived) {
    const a = String(reference ?? '');
    const b = String(derived ?? '');
    const map = new Int32Array(b.length).fill(-1);
    let i = 0;
    let j = 0;
    while (i < a.length && j < b.length) {
        if (a[i] === b[j]) {
            map[j] = i;
            i++;
            j++;
            continue;
        }
        const step = resync(a, i, b, j);
        i += step.reference;
        j += step.derived;
    }
    return map;
}

function previousMapped(map, before) {
    for (let j = Math.min(before, map.length) - 1; j >= 0; j--) {
        if (map[j] >= 0) {
            return map[j];
        }
    }
    return -1;
}

function nextMapped(map, from) {
    for (let j = Math.max(0, from); j < map.length; j++) {
        if (map[j] >= 0) {
            return map[j];
        }
    }
    return -1;
}

/**
 * The range in the reference text that covers `[start, end)` of the derived text.
 * Shown characters without a counterpart (an expanded macro) take the raw text that was
 * skipped over them along. Null when the range holds nothing that exists in the raw text.
 */
export function mapRange(map, start, end) {
    const from = Math.max(0, Math.min(map.length, Number(start) || 0));
    const to = Math.max(from, Math.min(map.length, Number(end) || 0));
    if (to <= from) {
        return null;
    }
    let rangeStart = -1;
    let rangeEnd = -1;
    for (let j = from; j < to; j++) {
        if (map[j] >= 0) {
            rangeStart = map[j];
            rangeEnd = map[j] + 1;
            break;
        }
    }
    if (rangeStart < 0) {
        // Nothing in the range was copied from the raw text: the raw text skipped around it, if any.
        const before = previousMapped(map, from);
        const after = nextMapped(map, to);
        return after - before > 1 ? { start: before + 1, end: after } : null;
    }
    if (map[from] < 0) {
        const before = previousMapped(map, from);
        if (rangeStart - before > 1) {
            rangeStart = before + 1;
        }
    }
    for (let j = to - 1; j > from; j--) {
        if (map[j] >= 0) {
            rangeEnd = map[j] + 1;
            break;
        }
    }
    if (map[to - 1] < 0) {
        const after = nextMapped(map, to);
        if (after - rangeEnd > 0) {
            rangeEnd = after;
        }
    }
    return { start: rangeStart, end: rangeEnd };
}

/**
 * Widens a raw range so an emphasis mark half inside it (the closing `*` of `*big*` when
 * the selection starts at "big") takes its partner along, instead of leaving a stray mark.
 */
function snapFormatting(raw, start, end) {
    let from = start;
    let to = end;
    let widened = true;
    while (widened && (from > 0 || to < raw.length)) {
        widened = false;
        const before = from > 0 ? raw[from - 1] : '';
        if (FORMATTING.includes(before) && raw.indexOf(before, from) < to && raw.indexOf(before, from) >= from) {
            from--;
            widened = true;
            continue;
        }
        const after = to < raw.length ? raw[to] : '';
        if (FORMATTING.includes(after) && raw.lastIndexOf(after, to - 1) >= from) {
            to++;
            widened = true;
        }
    }
    return { start: from, end: to };
}

/**
 * Offsets in `raw` for the shown range `[start, end)`.
 * @param {{ raw: string, plain: string, live?: string }} texts `plain` is `raw` rendered without
 * decorations; `live` (optional) is the text the reader selected in.
 * @returns {{ start: number, end: number } | null} Null when the shown text cannot be placed in the raw text.
 */
export function mapRenderedRange({ raw = '', plain = '', live = '' } = {}, start, end) {
    const reference = String(raw ?? '');
    const rendered = plain ? String(plain) : reference;
    const shown = String(live ?? '') || rendered;
    let range = { start: Number(start) || 0, end: Number(end) || 0 };
    if (shown !== rendered) {
        const step = mapRange(alignText(rendered, shown), range.start, range.end);
        if (!step) {
            return null;
        }
        range = step;
    }
    if (rendered === reference) {
        // Read straight against the raw text: hidden emphasis marks still need their partners.
        return shown === reference ? range : snapFormatting(reference, range.start, range.end);
    }
    const mapped = mapRange(alignText(reference, rendered), range.start, range.end);
    return mapped ? snapFormatting(reference, mapped.start, mapped.end) : null;
}
