// The narration line format and its tolerant parser. Pure and dependency-free.
//
//   @narrate: text
//   @say <speakerId> (expression): text
//   @aside: text
//   @epitaph: text            (epilogue only, last line)
//
// The parser never throws: it repairs what it can, drops what it must and
// reports flags. An empty result means the call failed.

export const EXPRESSIONS = Object.freeze([
    'neutral', 'pleased', 'smug', 'flustered', 'worried', 'shocked',
    'wince', 'grim', 'laughing', 'thinking', 'proud', 'mourning',
]);

export const NARRATION_LIMITS = Object.freeze({ minChars: 60, maxChars: 1800, epitaphChars: 120, asidesPerTurn: 1 });

const TAG_LINE = /^\s*@([a-z][a-z-]*)\b\s*([^:\n]*?)\s*:\s?(.*)$/i;
const SAY_HEAD = /^([a-z0-9][a-z0-9_-]{0,47})(?:\s*\(\s*([a-z]+)\s*\))?$/i;
const KAOMOJI = /\((?=[^()\n]*[^\u0000-\u007F])[^()\nA-Za-z]{1,16}\)/gu;
const THINK_BLOCK = /<(think|thinking|reasoning)>[\s\S]*?<\/\1>/gi;
const OPEN_THINK = /<(?:think|thinking|reasoning)>[\s\S]*$/i;
const REASONING_LEAD = /^\s*(?:okay|ok|alright|so|hmm)[,.]?\s+(?:the user|let me|i need|i should|i will|i'll|we need|first)\b/i;
const CHOICE_ITEM = /^\s*(?:[-*]\s*)?(?:\d{1,2}[.):]|\[\d{1,2}\]|option\s+\d)\s+\S/i;
const WHAT_NEXT = /\b(?:what do you do|what will you do|what would you like to do|what is your next move)\b[^.!?\n]*[?!.]*/gi;
const NUMBER_TALK = /\b(?:roll(?:ed|s)?|target|odds|chance|health|hp|doom|dc|d100|d20)\b[^.!?\n]{0,24}\b\d+\b|\b\d+\s*(?:%|per ?cent|hp\b|health\b)/i;

function clean(text) {
    return String(text ?? '').replace(/[ \t]+/g, ' ').trim();
}

/** Strips thinking blocks and a leading paragraph of visible reasoning. */
export function stripReasoning(text) {
    let value = String(text ?? '').replace(/\r\n?/g, '\n').replace(THINK_BLOCK, '');
    value = value.replace(OPEN_THINK, '');
    value = value.replace(/^\s*<\/(?:think|thinking|reasoning)>/i, '');
    const lines = value.split('\n');
    while (lines.length && (REASONING_LEAD.test(lines[0]) || !lines[0].trim()) && !/^\s*@/.test(lines[0])) {
        lines.shift();
    }
    return lines.join('\n');
}

/** Cuts at the last complete sentence within max; null when none fits. */
export function cutAtSentence(text, max) {
    const value = String(text ?? '');
    if (value.length <= max) return value;
    const head = value.slice(0, max);
    const match = head.match(/^[\s\S]*[.!?…][)"'\u2019\u201D]?(?=\s|$)/);
    return match ? match[0].trim() : '';
}

function stripKaomoji(text) {
    return clean(String(text).replace(KAOMOJI, ''));
}

function cutChoiceList(lines, flags) {
    for (let index = 0; index < lines.length; index += 1) {
        if (!CHOICE_ITEM.test(lines[index].replace(TAG_LINE, '$3'))) continue;
        const run = lines.slice(index, index + 3).filter(line => CHOICE_ITEM.test(line.replace(TAG_LINE, '$3'))).length;
        if (run >= 2) {
            flags.push('choice-list');
            return lines.slice(0, index);
        }
    }
    return lines;
}

function dropNumberSentences(text, flags) {
    if (!NUMBER_TALK.test(text)) return text;
    flags.push('numbers');
    const sentences = text.match(/[^.!?…]+[.!?…]*["'\u2019\u201D)]*\s*/g) ?? [text];
    return clean(sentences.filter(sentence => !NUMBER_TALK.test(sentence)).join(''));
}

/**
 * Parses model output into typed lines.
 * @param {string} text
 * @param {{speakers?: Record<string, {alive?: boolean}>, kaomoji?: 'none'|'sparing'|'frequent',
 *   asidesPerTurn?: number, maxChars?: number, epilogue?: boolean,
 *   aliases?: Record<string, string>, silenced?: string[]}} [options]
 * @returns {{lines: {tag: string, speaker?: string, expression?: string, text: string}[], epitaph: string|null, flags: string[], ok: boolean, chars: number}}
 */
export function parseNarration(text, options = {}) {
    const {
        speakers = {},
        kaomoji = 'sparing',
        asidesPerTurn = NARRATION_LIMITS.asidesPerTurn,
        maxChars = NARRATION_LIMITS.maxChars,
        epilogue = false,
        aliases = {},
        silenced = [],
    } = options;
    const flags = [];
    const stripped = stripReasoning(text);
    if (stripped !== String(text ?? '').replace(/\r\n?/g, '\n')) flags.push('reasoning');
    let raw = stripped.split('\n').filter(line => line.trim());
    raw = cutChoiceList(raw, flags);

    const lines = [];
    let epitaph = null;
    for (const source of raw) {
        const match = source.match(TAG_LINE);
        if (!match) {
            const last = lines[lines.length - 1];
            if (last) last.text = clean(`${last.text} ${source}`);
            else lines.push({ tag: 'narrate', text: clean(source) });
            continue;
        }
        const tag = match[1].toLowerCase();
        const head = clean(match[2]);
        const body = clean(match[3]);
        if (tag === 'epitaph') {
            if (epilogue) epitaph = clean(body).slice(0, NARRATION_LIMITS.epitaphChars) || null;
            else flags.push('stray-epitaph');
            continue;
        }
        if (tag === 'narrate' || tag === 'aside') {
            lines.push({ tag, text: body });
            continue;
        }
        if (tag === 'say') {
            const say = head.match(SAY_HEAD);
            const named = say ? say[1].toLowerCase() : '';
            const speaker = Object.hasOwn(aliases, named) ? aliases[named] : named;
            if (speaker === 'pc') {
                flags.push('pc-say');
                continue;
            }
            if (silenced.includes(speaker)) {
                flags.push('silenced-speaker');
                continue;
            }
            const known = Object.hasOwn(speakers, speaker) ? speakers[speaker] : null;
            if (!known) {
                flags.push('unknown-speaker');
                lines.push({ tag: 'narrate', text: body });
                continue;
            }
            if (known.alive === false) {
                flags.push('dead-speaker');
                lines.push({ tag: 'narrate', text: body });
                continue;
            }
            const expression = say[2] && EXPRESSIONS.includes(say[2].toLowerCase()) ? say[2].toLowerCase() : 'neutral';
            lines.push({ tag: 'say', speaker, expression, text: body });
            continue;
        }
        flags.push('unknown-tag');
        lines.push({ tag: 'narrate', text: body });
    }

    let asides = 0;
    let kaomojiKept = 0;
    const kept = [];
    for (const line of lines) {
        let value = line.text.replace(WHAT_NEXT, () => {
            flags.push('what-next');
            return '';
        });
        if (line.tag === 'aside') {
            asides += 1;
            if (asides > asidesPerTurn) {
                flags.push('aside-over-limit');
                continue;
            }
            if (kaomoji === 'none') value = stripKaomoji(value);
            else if (kaomoji === 'sparing') {
                value = clean(value.replace(KAOMOJI, face => (kaomojiKept++ < 1 ? face : '')));
            }
        } else if (KAOMOJI.test(value)) {
            KAOMOJI.lastIndex = 0;
            flags.push('kaomoji');
            value = stripKaomoji(value);
        }
        value = dropNumberSentences(clean(value), flags);
        if (value) kept.push({ ...line, text: value });
    }

    let total = 0;
    const fitted = [];
    const ceiling = Math.round(maxChars * 1.25);
    for (const line of kept) {
        if (total + line.text.length <= maxChars) {
            fitted.push(line);
            total += line.text.length;
            continue;
        }
        flags.push('too-long');
        const room = Math.max(0, ceiling - total);
        const cut = cutAtSentence(line.text, room);
        if (cut) {
            fitted.push({ ...line, text: cut });
            total += cut.length;
        }
        break;
    }
    const ok = fitted.some(line => line.tag === 'narrate');
    return { lines: fitted, epitaph, flags: [...new Set(flags)], ok, chars: total };
}

/** Writes typed lines back in the tagged format. */
export function renderLines(lines) {
    return (lines ?? []).map(line => {
        if (line.tag === 'say') return `@say ${line.speaker} (${line.expression ?? 'neutral'}): ${line.text}`;
        return `@${line.tag}: ${line.text}`;
    }).join('\n');
}

/** Plain reading text: one paragraph per line, speakers named, asides bracketed. */
export function plainNarration(lines, names = {}) {
    return (lines ?? []).map(line => {
        if (line.tag === 'say') return `${names[line.speaker] ?? line.speaker}: ${line.text}`;
        if (line.tag === 'aside') return /^\(.*\)$/.test(line.text) ? line.text : `(${line.text})`;
        return line.text;
    }).join('\n\n');
}
