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

const REASONING_TAGS = ['think', 'thinking', 'thought', 'reasoning'];
const MAX_JSON_DEPTH = 1024;

function stripLeadingReasoning(text) {
    let pos = 0;
    let lower = null;
    while (pos < text.length) {
        let start = pos;
        while (start < text.length && (text[start] === ' ' || text[start] === '\n' || text[start] === '\r' || text[start] === '\t' || /\s/.test(text[start]))) start++;
        if (start >= text.length || text[start] !== '<') break;
        const head = text.slice(start, start + 11).toLowerCase();
        const tag = REASONING_TAGS.find(name => head.startsWith(`<${name}>`));
        if (!tag) break;
        if (lower === null) lower = text.toLowerCase();
        const closeTag = `</${tag}>`;
        const close = lower.indexOf(closeTag, start + tag.length + 2);
        if (close < 0) return '';
        pos = close + closeTag.length;
    }
    return pos === 0 ? text : text.slice(pos);
}

function skipJsonSpace(text, pos) {
    while (pos < text.length) {
        const ch = text[pos];
        if (ch !== ' ' && ch !== '\t' && ch !== '\n' && ch !== '\r') break;
        pos++;
    }
    return pos;
}

function isHexDigit(code) {
    return (code >= 0x30 && code <= 0x39)
        || (code >= 0x41 && code <= 0x46)
        || (code >= 0x61 && code <= 0x66);
}

function scanJsonString(text, pos) {
    pos++;
    while (pos < text.length) {
        const code = text.charCodeAt(pos);
        if (code < 0x20) return { status: 'invalid', errorAt: pos };
        if (code === 0x22) return { status: 'ok', next: pos + 1 };
        if (code === 0x5c) {
            pos++;
            if (pos >= text.length) return { status: 'truncated' };
            const esc = text[pos];
            if (esc === 'u') {
                for (let i = 1; i <= 4; i++) {
                    if (pos + i >= text.length) return { status: 'truncated' };
                    if (!isHexDigit(text.charCodeAt(pos + i))) return { status: 'invalid', errorAt: pos + i };
                }
                pos += 5;
            } else if (esc === '"' || esc === '\\' || esc === '/' || esc === 'b' || esc === 'f' || esc === 'n' || esc === 'r' || esc === 't') {
                pos++;
            } else {
                return { status: 'invalid', errorAt: pos };
            }
        } else {
            pos++;
        }
    }
    return { status: 'truncated' };
}

function scanJsonNumber(text, pos) {
    if (text[pos] === '-') {
        pos++;
        if (pos >= text.length) return { status: 'truncated' };
    }
    if (text[pos] === '0') {
        pos++;
    } else if (text[pos] >= '1' && text[pos] <= '9') {
        while (pos < text.length && text[pos] >= '0' && text[pos] <= '9') pos++;
    } else {
        return { status: 'invalid', errorAt: pos };
    }
    if (pos < text.length && text[pos] === '.') {
        pos++;
        if (pos >= text.length) return { status: 'truncated' };
        if (!(text[pos] >= '0' && text[pos] <= '9')) return { status: 'invalid', errorAt: pos };
        while (pos < text.length && text[pos] >= '0' && text[pos] <= '9') pos++;
    }
    if (pos < text.length && (text[pos] === 'e' || text[pos] === 'E')) {
        pos++;
        if (pos < text.length && (text[pos] === '+' || text[pos] === '-')) pos++;
        if (pos >= text.length) return { status: 'truncated' };
        if (!(text[pos] >= '0' && text[pos] <= '9')) return { status: 'invalid', errorAt: pos };
        while (pos < text.length && text[pos] >= '0' && text[pos] <= '9') pos++;
    }
    return { status: 'ok', next: pos };
}

function scanJsonLiteral(text, pos) {
    const word = text[pos] === 't' ? 'true' : text[pos] === 'f' ? 'false' : 'null';
    for (let i = 1; i < word.length; i++) {
        if (pos + i >= text.length) return { status: 'truncated' };
        if (text[pos + i] !== word[i]) return { status: 'invalid', errorAt: pos + i };
    }
    return { status: 'ok', next: pos + word.length };
}

/**
 * Walks one JSON object or array from `start` in linear time. Distinguishes syntax errors inside
 * stray prose openers (`{ draft`, `{\n{`) from malformed outer JSON (`{"broken": x, "b": {"c": 1}}`)
 * and genuine EOF truncation (`{"a":{"b":1}`), so prose braces never block a later complete value
 * while broken or cut-off outer containers still fail as incomplete.
 * @param {string} text
 * @param {number} start
 * @returns {{ status: 'complete', end: number } | { status: 'truncated' } | { status: 'depth' } | { status: 'invalid', errorAt: number, committed: boolean }}
 */
function scanJsonValue(text, start) {
    const stack = [{ type: text[start], state: 'first' }];
    let pos = start + 1;
    let committed = false;
    while (stack.length > 0) {
        pos = skipJsonSpace(text, pos);
        if (pos >= text.length) return { status: 'truncated' };
        const frame = stack[stack.length - 1];
        const ch = text[pos];
        if (frame.type === '{' && (frame.state === 'first' || frame.state === 'key')) {
            if (frame.state === 'first' && ch === '}') {
                stack.pop();
                if (stack.length === 0) return { status: 'complete', end: pos };
                committed = true;
                pos++;
                continue;
            }
            if (ch !== '"') return { status: 'invalid', errorAt: pos, committed };
            const str = scanJsonString(text, pos);
            if (str.status !== 'ok') return str.status === 'invalid' ? { ...str, committed } : str;
            frame.state = 'colon';
            pos = str.next;
            continue;
        }
        if (frame.state === 'colon') {
            if (ch !== ':') return { status: 'invalid', errorAt: pos, committed };
            frame.state = 'value';
            committed = true;
            pos++;
            continue;
        }
        if (frame.state === 'comma') {
            if (ch === ',') {
                frame.state = frame.type === '{' ? 'key' : 'value';
                committed = true;
                pos++;
                continue;
            }
            if ((frame.type === '{' && ch === '}') || (frame.type === '[' && ch === ']')) {
                stack.pop();
                if (stack.length === 0) return { status: 'complete', end: pos };
                committed = true;
                pos++;
                continue;
            }
            return { status: 'invalid', errorAt: pos, committed };
        }
        if (frame.type === '[' && frame.state === 'first' && ch === ']') {
            stack.pop();
            if (stack.length === 0) return { status: 'complete', end: pos };
            committed = true;
            pos++;
            continue;
        }
        frame.state = 'comma';
        if (ch === '{' || ch === '[') {
            if (stack.length >= MAX_JSON_DEPTH) return { status: 'depth' };
            stack.push({ type: ch, state: 'first' });
            pos++;
        } else if (ch === '"') {
            const str = scanJsonString(text, pos);
            if (str.status !== 'ok') return str.status === 'invalid' ? { ...str, committed } : str;
            pos = str.next;
        } else if (ch === '-' || (ch >= '0' && ch <= '9')) {
            const num = scanJsonNumber(text, pos);
            if (num.status !== 'ok') return num.status === 'invalid' ? { ...num, committed } : num;
            pos = num.next;
        } else if (ch === 't' || ch === 'f' || ch === 'n') {
            const lit = scanJsonLiteral(text, pos);
            if (lit.status !== 'ok') return lit.status === 'invalid' ? { ...lit, committed } : lit;
            pos = lit.next;
        } else {
            return { status: 'invalid', errorAt: pos, committed };
        }
    }
    return { status: 'truncated' };
}

function parseExtractedJson(text) {
    const candidates = [];
    let pos = 0;
    let nextBrace = text.indexOf('{');
    let nextBracket = text.indexOf('[');
    let sawDepthError = false;
    let sawInvalidOpener = false;
    while (pos < text.length) {
        if (nextBrace >= 0 && nextBrace < pos) nextBrace = text.indexOf('{', pos);
        if (nextBracket >= 0 && nextBracket < pos) nextBracket = text.indexOf('[', pos);
        const start = nextBrace < 0 ? nextBracket : nextBracket < 0 ? nextBrace : Math.min(nextBrace, nextBracket);
        if (start < 0) break;
        const scan = scanJsonValue(text, start);
        if (scan.status === 'complete') {
            const after = skipJsonSpace(text, scan.end + 1);
            const nextCh = text[after];
            if (nextCh !== '}' && nextCh !== ']' && !(sawInvalidOpener && nextCh === ',')) {
                candidates.push(text.slice(start, scan.end + 1));
            }
            pos = scan.end + 1;
        } else if (scan.status === 'truncated') {
            break;
        } else if (scan.status === 'depth') {
            sawDepthError = true;
            break;
        } else {
            if (scan.committed) break;
            sawInvalidOpener = true;
            pos = Math.max(start + 1, scan.errorAt);
        }
    }
    if (!sawDepthError) {
        for (let i = candidates.length - 1; i >= 0; i--) {
            try { return JSON.parse(candidates[i]); } catch { /* try an earlier value */ }
        }
    }
    if (sawDepthError) throw new SyntaxError('JSON nesting depth limit exceeded');
    try {
        return JSON.parse(text);
    } catch (error) {
        if (error instanceof SyntaxError) throw error;
        throw new SyntaxError(error?.message || 'Invalid JSON');
    }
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
    const source = stripLeadingReasoning(String(text ?? ''));
    try {
        return JSON.parse(stripCreatorCodeFence(source));
    } catch {
        const fenced = creatorFenceBody(source);
        if (fenced !== null) {
            try { return JSON.parse(fenced); } catch { return parseExtractedJson(fenced); }
        }
        return parseExtractedJson(source);
    }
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
