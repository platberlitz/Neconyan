const MAX_PARAGRAPHS = 40;

export function plainText(value) {
    return String(value ?? '')
        .replace(/\r\n?/g, '\n')
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
        .trim();
}

export function paragraphs(value) {
    const text = plainText(value);
    if (!text) return [];
    return text
        .split(/\n\s*\n/)
        .map(part => part.replace(/\s*\n\s*/g, ' ').trim())
        .filter(Boolean)
        .slice(0, MAX_PARAGRAPHS);
}

export function firstSentence(value, max = 140) {
    const text = plainText(value).replace(/\s+/g, ' ');
    if (!text) return '';
    const match = text.match(/^.*?[.!?](\s|$)/);
    const sentence = (match ? match[0] : text).trim();
    return sentence.length > max ? `${sentence.slice(0, max - 3).trimEnd()}...` : sentence;
}
