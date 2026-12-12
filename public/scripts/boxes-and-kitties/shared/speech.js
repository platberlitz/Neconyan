// The spoken-line format guard (spec 2.4.1, 8.19). The browser and the server
// run this same pure module, so a line the field accepts is a line the server
// accepts. The guard only reads the text: it never changes a roll (INV-19).

export const SPEECH_MAX_CHARS = 280;

export const SPEECH_HELP = 'Words spoken aloud only. Your chosen card decides what you do.';

const INVISIBLE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u00AD\u200B-\u200F\u2028-\u202E\u2060-\u2064\u2066-\u206F\uFEFF]/g;
const OUTER_QUOTES = [['"', '"'], ['\'', '\''], ['\u201C', '\u201D'], ['\u2018', '\u2019'], ['\u00AB', '\u00BB']];

const STOPS = Object.freeze([
    { id: 'macro', test: /\{\{|\}\}|<\||\|>/, reason: 'Macros in double braces are not speech.' },
    { id: 'tag', test: /<\s*\/?\s*[a-z!?][^>]*>?/i, reason: 'Tags such as <this> are not speech.' },
    { id: 'stage', test: /\*[^*\n]*\*|(?:^|\s)_[^_\n]+_(?=$|[\s.,!?;:])|\*/, reason: 'Stage directions such as *this* are not speech.' },
    { id: 'bracket', test: /[()[\]{}<>]/, reason: 'Brackets are not speech. Say the words only.' },
    { id: 'code', test: /`/, reason: 'Code marks are not speech.' },
    { id: 'command', test: /^[/!.][a-z]/i, reason: 'Commands such as /this are not speech.' },
    { id: 'label', test: /^(?:@\s*\w+|(?:system|assistant|user|narrator|gm|ooc|dm|note)\s*:)/i, reason: 'Speaker labels are not speech. Just say the words.' },
]);

function length(text) {
    return [...text].length;
}

/**
 * Tidies a line the way the server stores it: no control or invisible
 * characters, single spaces, one pair of outer quotes removed.
 * @param {unknown} value
 * @returns {string}
 */
export function cleanSpeech(value) {
    if (typeof value !== 'string') return '';
    let text = value.normalize('NFC').replace(INVISIBLE, '').replace(/\s+/g, ' ').trim();
    for (const [open, close] of OUTER_QUOTES) {
        if (text.length > 1 && text.startsWith(open) && text.endsWith(close)) {
            const inner = text.slice(open.length, -close.length);
            if (!inner.includes(open) && !inner.includes(close)) text = inner.trim();
            break;
        }
    }
    return text;
}

/**
 * How many characters are left for the line as typed.
 * @param {unknown} value
 */
export function speechLeft(value) {
    return SPEECH_MAX_CHARS - length(cleanSpeech(value));
}

/**
 * Checks one spoken line. Empty means no line.
 * @param {unknown} value
 * @returns {{ ok: true, spoken: string|null } | { ok: false, code: 'say_too_long'|'say_markup', reason: string, stop: string }}
 */
export function checkSpeech(value) {
    const spoken = cleanSpeech(value);
    if (!spoken) return { ok: true, spoken: null };
    if (length(spoken) > SPEECH_MAX_CHARS) {
        return { ok: false, code: 'say_too_long', stop: 'length', reason: `That line is too long. Keep it to ${SPEECH_MAX_CHARS} characters.` };
    }
    const stop = STOPS.find(rule => rule.test.test(spoken));
    if (stop) return { ok: false, code: 'say_markup', stop: stop.id, reason: stop.reason };
    return { ok: true, spoken };
}

/**
 * Shortens a stored line for places that only note it, such as the summary.
 * @param {string} spoken
 * @param {number} max
 */
export function shortSpeech(spoken, max = 80) {
    const text = cleanSpeech(spoken);
    const chars = [...text];
    if (chars.length <= max) return text;
    const cut = chars.slice(0, max - 1).join('');
    const space = cut.lastIndexOf(' ');
    return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}\u2026`;
}
