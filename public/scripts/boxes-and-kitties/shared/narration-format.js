const MAX_PARAGRAPHS = 40;

export function plainText(value) {
    return String(value ?? '')
        .replace(/\r\n?/g, '\n')
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
        .trim();
}

/** Takes the asterisks off *emphasis*; `open` also takes one still waiting for its other end. */
export function unmark(value, open = false) {
    const mark = /(?<![\w*])(\*{1,3})(?=[^\s*])([^*]*[^\s*])\1(?![\w*])/g;
    const text = String(value ?? '').replace(mark, '$2').replace(mark, '$2');
    return open ? text.replace(/(?<![\w*])\*{1,3}(?=[^\s*][^*]*$)/, '') : text;
}

export function paragraphs(value) {
    const text = unmark(plainText(value));
    if (!text) return [];
    return text
        .split(/\n\s*\n/)
        .map(part => part.replace(/\s*\n\s*/g, ' ').trim())
        .filter(Boolean)
        .slice(0, MAX_PARAGRAPHS);
}
