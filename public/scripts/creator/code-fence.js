/**
 * Removes one Markdown code fence wrapped around a whole reply, such as ```json ... ```.
 * Plain string checks keep this linear on any input; a fence regex with whitespace on
 * both sides of a lazy body backtracks badly on long replies.
 * @param {unknown} text Model reply.
 * @returns {string} The trimmed reply without its surrounding fence.
 */
export function stripCreatorCodeFence(text) {
    const source = String(text ?? '').trim();
    if (source.length < 6 || !source.startsWith('```') || !source.endsWith('```')) return source;
    let body = source.slice(3, -3);
    if (body.slice(0, 4).toLowerCase() === 'json') body = body.slice(4);
    return body.trim();
}

/**
 * The body of the code fence that holds a reply, with any line of commentary before it. The tag
 * may touch the content (```json{). A fence that only appears inside the content is left alone.
 * @param {string} text Model reply.
 * @returns {string | null} The trimmed fence body, or null when the reply carries no such fence.
 */
export function creatorFenceBody(text) {
    const open = text.indexOf('```');
    if (open < 0 || text.slice(0, open).includes('{') || text.slice(0, open).includes('[')) return null;
    let start = open + 3;
    if (text.slice(start, start + 4).toLowerCase() === 'json') start += 4;
    const close = text.lastIndexOf('```');
    const end = close > open && !text.slice(close + 3).trim() ? close : text.length;
    return text.slice(start, end).trim();
}

const MAX_JSON_OPENERS = 16;

/**
 * Whether the text before a JSON opener is itself an unfinished value. An opener inside a value
 * that has not closed belongs to that value, so a reply cut short after an inner object is still
 * incomplete, while prose before the value never leaves one open.
 * @param {string} text Model reply.
 * @param {number} end Where the opener sits.
 * @returns {boolean}
 */
function insideUnclosedValue(text, end) {
    let depth = 0;
    let quoted = false;
    for (let at = 0; at < end; at++) {
        const char = text[at];
        if (quoted) {
            if (char === '\\') at++;
            else if (char === '"') quoted = false;
        } else if (char === '"') quoted = true;
        else if (char === '{' || char === '[') depth++;
        else if (char === '}' || char === ']') depth--;
    }
    return depth > 0 || quoted;
}

/**
 * The JSON value a model reply carries. Catelier asks for JSON, but a prefill may start the reply
 * with a line of prose, and a model may add a fence or a short commentary before the value. Whole
 * candidates are tried in turn, so a value that stops mid-way still fails to parse and callers keep
 * reporting the reply as incomplete.
 * @param {unknown} text Model reply.
 * @returns {any} The parsed value.
 * @throws {SyntaxError} When the reply carries no whole JSON value.
 */
export function parseCreatorJson(text) {
    const source = String(text ?? '');
    const candidates = [stripCreatorCodeFence(source)];
    const fenced = creatorFenceBody(source);
    if (fenced) candidates.push(fenced);
    let openers = 0;
    for (const [open, close] of [['{', '}'], ['[', ']']]) {
        const last = source.lastIndexOf(close);
        for (let at = source.indexOf(open); at >= 0 && openers < MAX_JSON_OPENERS; at = source.indexOf(open, at + 1)) {
            if (last > at && !insideUnclosedValue(source, at)) candidates.push(source.slice(at, last + 1));
            openers++;
        }
    }
    let failure;
    for (const candidate of candidates) {
        try { return JSON.parse(candidate); } catch (error) { failure ??= error; }
    }
    throw failure;
}

/**
 * Whether lore text is already wrapped as '[', newline, content, newline, ']'.
 * Matches /^\[\s*\n[\s\S]*\n\s*\]$/ without its backtracking on long whitespace.
 * @param {string} text Trimmed lore text.
 * @returns {boolean}
 */
export function hasCreatorLoreBrackets(text) {
    if (text.length < 4 || text[0] !== '[' || text[text.length - 1] !== ']') return false;
    const first = text.indexOf('\n', 1);
    const last = text.lastIndexOf('\n', text.length - 2);
    if (first < 0 || last <= first) return false;
    return !/\S/.test(text.slice(1, first)) && !/\S/.test(text.slice(last + 1, -1));
}
