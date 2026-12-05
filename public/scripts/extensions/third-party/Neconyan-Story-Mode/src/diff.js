/**
 * Word-level diff between two versions of a passage. Pure helpers: no host, no DOM.
 *
 * `diffWords` returns the passages cut into runs of `same`, `del` (only in the old
 * text) and `ins` (only in the new text). Two long passages are first cut back to
 * the span where they differ, so the comparison itself stays small.
 */

const MAX_CELLS = 1_000_000;
const WORD = /\S+/gu;
// Scripts written without spaces between words (Chinese, Japanese, Thai) compare
// character by character; everything else compares whole words, so a rewrite reads
// as words swapped rather than letters shuffled.
const UNSPACED = '\\u0e00-\\u0e7f\\u3040-\\u30ff\\u3400-\\u4dbf\\u4e00-\\u9fff\\uff66-\\uff9f';
const LETTERS = `[^\\s\\p{P}\\p{S}${UNSPACED}]+`;
const TOKEN = new RegExp(`\\s+|${LETTERS}(?:['\\u2019-]${LETTERS})*|[^\\s]\\p{M}*`, 'gu');

/** Whitespace, words and punctuation as separate tokens, so nothing is invented or lost. */
export function tokenize(text) {
    return String(text ?? '').match(TOKEN) ?? [];
}

export function applyReplacement(value, start, end, replacement) {
    const source = String(value ?? '');
    const from = Math.max(0, Math.min(source.length, Number(start) || 0));
    const to = Math.max(from, Math.min(source.length, Number(end) || 0));
    return source.slice(0, from) + String(replacement ?? '') + source.slice(to);
}

/**
 * Joins token runs. A changed stretch reads as one removal followed by one addition:
 * a lone space between two changes joins both sides instead of splitting them.
 */
function merge(segments) {
    const out = [];
    let removed = '';
    let added = '';
    const push = (type, text) => {
        const last = out[out.length - 1];
        if (last && last.type === type) {
            last.text += text;
        } else if (text) {
            out.push({ type, text });
        }
    };
    const flush = () => {
        push('del', removed);
        push('ins', added);
        removed = '';
        added = '';
    };
    segments.forEach((segment, index) => {
        if (segment.type === 'del') {
            removed += segment.text;
        } else if (segment.type === 'ins') {
            added += segment.text;
        } else if ((removed || added) && !segment.text.trim() && segments[index + 1] && segments[index + 1].type !== 'same') {
            removed += segment.text;
            added += segment.text;
        } else {
            flush();
            push('same', segment.text);
        }
    });
    flush();
    return out;
}

function longestCommonRuns(a, aStart, aEnd, b, bStart, bEnd) {
    const n = aEnd - aStart;
    const m = bEnd - bStart;
    const width = m + 1;
    const table = new Int32Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i--) {
        for (let j = m - 1; j >= 0; j--) {
            table[i * width + j] = a[aStart + i] === b[bStart + j]
                ? table[(i + 1) * width + j + 1] + 1
                : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
        }
    }
    const segments = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
        if (a[aStart + i] === b[bStart + j]) {
            segments.push({ type: 'same', text: a[aStart + i] });
            i++;
            j++;
        } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) {
            segments.push({ type: 'del', text: a[aStart + i] });
            i++;
        } else {
            segments.push({ type: 'ins', text: b[bStart + j] });
            j++;
        }
    }
    for (; i < n; i++) {
        segments.push({ type: 'del', text: a[aStart + i] });
    }
    for (; j < m; j++) {
        segments.push({ type: 'ins', text: b[bStart + j] });
    }
    return segments;
}

/**
 * @param {string} before The passage as it was.
 * @param {string} after The passage as it is now.
 * @returns {{ type: 'same'|'del'|'ins', text: string }[]} Runs covering both passages.
 */
export function diffWords(before = '', after = '') {
    const a = tokenize(before);
    const b = tokenize(after);
    let start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) {
        start++;
    }
    let aEnd = a.length;
    let bEnd = b.length;
    while (aEnd > start && bEnd > start && a[aEnd - 1] === b[bEnd - 1]) {
        aEnd--;
        bEnd--;
    }
    const head = a.slice(0, start).map((text) => ({ type: 'same', text }));
    const tail = a.slice(aEnd).map((text) => ({ type: 'same', text }));
    const middle = (aEnd - start) * (bEnd - start) > MAX_CELLS
        ? [
            ...a.slice(start, aEnd).map((text) => ({ type: 'del', text })),
            ...b.slice(start, bEnd).map((text) => ({ type: 'ins', text })),
        ]
        : longestCommonRuns(a, start, aEnd, b, start, bEnd);
    return merge([...head, ...middle, ...tail]);
}

/** True when the two passages read the same apart from spacing. */
export function isBlankChange(before = '', after = '') {
    return String(before ?? '').replace(/\s+/gu, ' ') === String(after ?? '').replace(/\s+/gu, ' ');
}

/** Number of words removed and added, for a compact caption under the preview. */
export function diffStats(segments = []) {
    let removed = 0;
    let added = 0;
    for (const segment of segments) {
        if (segment.type === 'del') {
            removed += (segment.text.match(WORD) ?? []).length;
        } else if (segment.type === 'ins') {
            added += (segment.text.match(WORD) ?? []).length;
        }
    }
    return { removed, added, changed: removed + added > 0 };
}

/** The new passage reassembled from the runs, for checking a diff against its source. */
export function joinDiff(segments = [], side = 'after') {
    return segments
        .filter((segment) => segment.type === 'same' || segment.type === (side === 'after' ? 'ins' : 'del'))
        .map((segment) => segment.text)
        .join('');
}

/**
 * Draws diff runs as text, `del` and `ins` nodes in a fragment. A removal and
 * its replacement side by side get the joined class, so they never read as
 * one word.
 */
export function renderDiffSegments(segments = [], doc = globalThis.document) {
    const fragment = doc.createDocumentFragment();
    let previous = 'same';
    for (const segment of segments) {
        if (segment.type === 'same') {
            fragment.append(doc.createTextNode(segment.text));
        } else {
            const mark = doc.createElement(segment.type === 'del' ? 'del' : 'ins');
            mark.textContent = segment.text;
            if (previous !== 'same' && previous !== segment.type) mark.className = 'sbstory-diff-joined';
            fragment.append(mark);
        }
        previous = segment.type;
    }
    return fragment;
}

/** A word-level diff of two passages, ready to append to a preview body. */
export function renderWordDiff(beforeText, afterText, doc = globalThis.document) {
    return renderDiffSegments(diffWords(String(beforeText ?? ''), String(afterText ?? '')), doc);
}
