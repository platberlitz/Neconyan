/** At most `max` characters. A shortened text ends after a whole word and says so with '...'. */
export function shortText(value, max = 140) {
    const text = String(value ?? '').replace(/\s+/g, ' ').trim();
    if (text.length <= max) return text;
    const cut = text.slice(0, max - 2);
    const words = cut.includes(' ') ? cut.slice(0, cut.lastIndexOf(' ')) : cut.slice(0, -1);
    return `${words.replace(/[\s.,;:!?…-]+$/u, '')}...`;
}
