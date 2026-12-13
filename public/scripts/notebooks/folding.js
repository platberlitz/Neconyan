function shortKey(value) {
    let first = 2166136261;
    let second = 5381;
    for (let index = 0; index < value.length; index++) {
        first = Math.imul(first ^ value.charCodeAt(index), 16777619);
        second = Math.imul(second, 33) ^ value.charCodeAt(index);
    }
    return `h_${(first >>> 0).toString(16).padStart(8, '0')}${(second >>> 0).toString(16).padStart(8, '0')}`;
}

function isSpaceOrTab(char) {
    return char === ' ' || char === '\t';
}

function isBlockIdChar(code) {
    return (code >= 48 && code <= 57)
        || (code >= 65 && code <= 90)
        || (code >= 97 && code <= 122)
        || code === 95
        || code === 45;
}

function parseFenceLine(line) {
    let index = 0;
    while (index < 3 && index < line.length && line[index] === ' ') index++;
    const char = line[index];
    if (char !== '`' && char !== '~') return null;
    let end = index;
    while (end < line.length && line[end] === char) end++;
    const length = end - index;
    if (length < 3) return null;
    return { char, length, rest: line.slice(end) };
}

function stripClosingAtxHashes(text) {
    let end = text.length;
    while (end > 0 && isSpaceOrTab(text[end - 1])) end--;
    const hashEnd = end;
    while (end > 0 && text[end - 1] === '#') end--;
    if (end === hashEnd || end === 0 || !isSpaceOrTab(text[end - 1])) return text;
    while (end > 0 && isSpaceOrTab(text[end - 1])) end--;
    return text.slice(0, end);
}

function parseAtxHeading(line) {
    let index = 0;
    while (index < 3 && index < line.length && line[index] === ' ') index++;
    const hashStart = index;
    while (index < line.length && line[index] === '#' && index - hashStart < 6) index++;
    const level = index - hashStart;
    if (level === 0) return null;
    if (index < line.length && !isSpaceOrTab(line[index])) return null;
    while (index < line.length && isSpaceOrTab(line[index])) index++;
    return { level, text: stripClosingAtxHashes(line.slice(index)) };
}

function stripTrailingBlockId(text) {
    let end = text.length;
    while (end > 0 && /\s/.test(text[end - 1])) end--;
    const idEnd = end;
    while (end > 0 && isBlockIdChar(text.charCodeAt(end - 1))) end--;
    if (end === idEnd || end === 0 || text[end - 1] !== '^') return text;
    const caret = end - 1;
    if (caret === 0 || !/\s/.test(text[caret - 1])) return text;
    let cut = caret - 1;
    while (cut > 0 && /\s/.test(text[cut - 1])) cut--;
    return text.slice(0, cut);
}

/** Use the store's property-block boundaries without parsing or rewriting its contents. */
export function splitNoteFrontmatter(text) {
    const source = String(text ?? '');
    const bom = source.startsWith('\uFEFF') ? 1 : 0;
    const ordinary = { frontmatter: '', body: source.slice(bom), bodyStart: bom, hasFrontmatter: false };
    const open = /^---[ \t]*\r?\n/.exec(source.slice(bom));
    if (!open) return ordinary;
    const start = bom + open[0].length;
    const close = /^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/gm;
    close.lastIndex = start;
    const end = close.exec(source);
    if (!end) return ordinary;
    const bodyStart = end.index + end[0].length;
    return { frontmatter: source.slice(start, end.index).replace(/\r?\n$/, ''), body: source.slice(bodyStart), bodyStart, hasFrontmatter: true };
}

/** Heading locations are presentation data. The Markdown string is never changed. */
export function headingSections(source) {
    const text = String(source ?? '');
    const lines = [];
    for (const match of text.matchAll(/[^\r\n]*(?:\r\n|\n|\r|$)/g)) {
        if (!match[0]) break;
        const content = match[0].replace(/(?:\r\n|\n|\r)$/, '');
        const bom = match.index === 0 && content.startsWith('\uFEFF') ? 1 : 0;
        lines.push({ text: content.slice(bom), start: match.index, contentEnd: match.index + content.length, end: match.index + match[0].length });
    }
    const front = splitNoteFrontmatter(text);
    const bodyStart = front.hasFrontmatter ? front.bodyStart : 0;
    const headings = [];
    const ancestors = [];
    const occurrences = new Map();
    let fence = null;
    for (let index = 0; index < lines.length; index++) {
        const line = lines[index];
        if (line.start < bodyStart) continue;
        const fenced = parseFenceLine(line.text);
        if (fence) {
            if (fenced && fenced.char === fence.char && fenced.length >= fence.length && !fenced.rest.trim()) fence = null;
            continue;
        }
        if (fenced && !(fenced.char === '`' && fenced.rest.includes('`'))) {
            fence = { char: fenced.char, length: fenced.length };
            continue;
        }
        const atx = parseAtxHeading(line.text);
        const underline = !atx && line.text.trim() && !/^ {4}|^\t|^ {0,3}[>\-+*]\s/.test(line.text)
            ? /^ {0,3}(=+|-+)[ \t]*$/.exec(lines[index + 1]?.text ?? '') : null;
        if (!atx && !underline) continue;
        const level = atx ? atx.level : underline[1][0] === '=' ? 1 : 2;
        const title = stripTrailingBlockId(atx ? atx.text : line.text.trim()).trim();
        const lastLine = underline ? lines[++index] : line;
        while (ancestors.length && ancestors.at(-1).level >= level) ancestors.pop();
        const identity = JSON.stringify([ancestors.map(item => item.key), level, title]);
        const occurrence = occurrences.get(identity) ?? 0;
        occurrences.set(identity, occurrence + 1);
        const key = shortKey(JSON.stringify([ancestors.map(item => item.key), level, title, occurrence]));
        const heading = { level, text: title, offset: line.start, from: lastLine.contentEnd, to: text.length, end: text.length, key };
        headings.push(heading);
        ancestors.push(heading);
    }
    const open = [];
    for (const heading of headings) {
        while (open.length && open.at(-1).level >= heading.level) {
            const previous = open.pop();
            previous.end = heading.offset;
            const newline = text.slice(Math.max(0, heading.offset - 2), heading.offset).endsWith('\r\n') ? 2 : 1;
            previous.to = Math.max(previous.from, heading.offset - newline);
        }
        open.push(heading);
    }
    return headings;
}

export function topLevelSections(headings) {
    const result = [];
    let end = -1;
    for (const heading of headings) {
        if (heading.offset < end || heading.to <= heading.from) continue;
        result.push(heading);
        end = heading.end;
    }
    return result;
}
