// The narration line format and its tolerant parser. Pure and dependency-free.
//
//   @narrate: text
//   @say <speakerId> (expression): text
//   @aside: text
//   @epitaph: text            (epilogue only, last line)
//
// The parser never throws: it repairs what it can, drops what it must and
// reports flags. An empty result means the call failed.

import { KAOMOJI_RE, hasAnyFaceGlyph, hasKaomoji, stripKaomoji as stripKaomojiBase } from './house-voice.js';

export const EXPRESSIONS = Object.freeze([
    'neutral', 'pleased', 'smug', 'flustered', 'worried', 'shocked',
    'wince', 'grim', 'laughing', 'thinking', 'proud', 'mourning',
]);

export const NARRATION_LIMITS = Object.freeze({
    minChars: 60,
    maxChars: 1800,
    epitaphChars: 120,
    asidesPerTurn: 1,
    playerLinesPerTurn: 2,
    playerLineChars: 200,
});

function normaliseForEcho(text) {
    return String(text ?? '')
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function isPlayerSpokenEcho(lineText, spokenText) {
    const a = normaliseForEcho(lineText);
    const b = normaliseForEcho(spokenText);
    if (!a || !b) return false;
    if (a === b) return true;
    if (b.length >= 12 && (a.includes(b) || b.includes(a))) return true;
    const wordsA = new Set(a.split(' ').filter(w => w.length > 2));
    const wordsB = new Set(b.split(' ').filter(w => w.length > 2));
    if (wordsA.size < 3 || wordsB.size < 3) return false;
    let overlap = 0;
    for (const w of wordsA) if (wordsB.has(w)) overlap++;
    return overlap / Math.min(wordsA.size, wordsB.size) >= 0.8;
}

const TAG_LINE = /^\s*@([a-z][a-z-]*)\b\s*([^:\n]*?)\s*:\s?(.*)$/i;
const SAY_HEAD = /^([a-z0-9][a-z0-9 _'-]{0,47}?)(?:\s*\(\s*([a-z]+)\s*\))?$/i;
const EXPR_HEAD = /^(?:(?:pc|player)\s*)?(?:\(\s*([a-z]+)\s*\))?$/i;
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

function stripKaomoji(text, strict = false) {
    return clean(stripKaomojiBase(text, { strict }));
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

function escapeRegex(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const SPEECH_VERBS = 'says|said|whispers|whispered|snaps|snapped|murmurs|murmured|shouts|shouted|calls|called|asks|asked|replies|replied|answers|answered|mutters|muttered|grumbles|grumbled|laughs|laughed|adds|added|sighs|sighed';

function activeNamedSpeakers(speakers, names, silenced) {
    const entries = [];
    for (const [id, rawName] of Object.entries(names ?? {})) {
        const name = clean(rawName);
        if (!name || silenced.includes(id)) continue;
        const known = Object.hasOwn(speakers, id) ? speakers[id] : null;
        if (!known || known.alive === false) continue;
        entries.push({ id, name });
    }
    return entries.sort((a, b) => b.name.length - a.name.length);
}

/**
 * Splits untagged prose when a line opens with a known living speaker's name
 * followed by a colon or speech verb and quoted dialogue.
 */
function splitProse(paragraph, activeSpeakers) {
    const text = clean(paragraph);
    if (!text) return [];
    if (!activeSpeakers.length) return [{ tag: 'narrate', text }];
    for (const { id, name } of activeSpeakers) {
        const escaped = escapeRegex(name);
        const colonMatch = text.match(new RegExp(`^${escaped}(?:\\s*\\(\\s*([a-z]+)\\s*\\))?\\s*:\\s*(.+)$`, 'i'));
        if (colonMatch) {
            const rawExpr = colonMatch[1]?.toLowerCase() ?? '';
            const expression = EXPRESSIONS.includes(rawExpr) ? rawExpr : 'neutral';
            const speech = clean(colonMatch[2]).replace(/^["\u201C\u2018](.+)["\u201D\u2019]$/, '$1');
            if (speech) return [{ tag: 'say', speaker: id, expression, text: speech }];
        }
        const verbMatch = text.match(new RegExp(`^${escaped}\\s+(?:${SPEECH_VERBS})\\s*[,:]?\\s*["\u201C\u2018]([^"\u201D\u2019]+)["\u201D\u2019](.*)$`, 'i'));
        if (verbMatch) {
            const speech = clean(verbMatch[1]);
            const tail = clean(verbMatch[2]).replace(/^[,.;:\s]+/, '');
            if (speech) {
                const out = [{ tag: 'say', speaker: id, expression: 'neutral', text: speech }];
                if (tail) out.push({ tag: 'narrate', text: tail });
                return out;
            }
        }
    }
    return [{ tag: 'narrate', text }];
}

/**
 * Parses model output into typed lines.
 * @param {string} text
 * @param {{speakers?: Record<string, {alive?: boolean}>, names?: Record<string, string>,
 *   kaomoji?: 'none'|'sparing'|'frequent', asidesPerTurn?: number, maxChars?: number,
 *   epilogue?: boolean, aliases?: Record<string, string>, silenced?: string[]}} [options]
 * @returns {{lines: {tag: string, speaker?: string, expression?: string, text: string}[], epitaph: string|null, flags: string[], ok: boolean, chars: number}}
 */
export function parseNarration(text, options = {}) {
    const {
        speakers = {},
        names = {},
        kaomoji = 'sparing',
        kaomojiInDialogue = false,
        kaomojiOnHostNarration = false,
        hostSpeakerIds = [],
        asidesPerTurn = NARRATION_LIMITS.asidesPerTurn,
        maxChars = NARRATION_LIMITS.maxChars,
        epilogue = false,
        aliases = {},
        silenced = [],
        writeForPlayer = false,
        spoken = '',
    } = options;
    const hostSpeakers = new Set(Array.isArray(hostSpeakerIds) ? hostSpeakerIds : []);
    const flags = [];
    const stripped = stripReasoning(text);
    if (stripped !== String(text ?? '').replace(/\r\n?/g, '\n')) flags.push('reasoning');
    const rawWithBreaks = stripped.split('\n');
    const nonEmpty = rawWithBreaks.filter(line => line.trim());
    const trimmedCount = cutChoiceList(nonEmpty, flags).length;

    const activeSpeakers = activeNamedSpeakers(speakers, names, silenced);
    const lines = [];
    let epitaph = null;
    let playerLines = 0;
    let seenNonEmpty = 0;
    let sawBlank = false;

    const pushPlayerLine = (rawBody, rawExpr = '') => {
        if (!writeForPlayer) {
            flags.push('pc-say');
            return;
        }
        const trimmedBody = clean(rawBody).slice(0, NARRATION_LIMITS.playerLineChars);
        if (!trimmedBody) return;
        if (spoken && isPlayerSpokenEcho(trimmedBody, spoken)) {
            flags.push('pc-echo');
            return;
        }
        if (playerLines >= NARRATION_LIMITS.playerLinesPerTurn) {
            flags.push('pc-over-limit');
            return;
        }
        playerLines += 1;
        const exprKey = String(rawExpr ?? '').toLowerCase();
        const expression = exprKey && EXPRESSIONS.includes(exprKey) ? exprKey : 'neutral';
        lines.push({ tag: 'player', speaker: 'pc', expression, text: trimmedBody });
    };

    for (const source of rawWithBreaks) {
        if (!source.trim()) {
            if (lines.length) sawBlank = true;
            continue;
        }
        if (seenNonEmpty >= trimmedCount) break;
        seenNonEmpty += 1;

        const match = source.match(TAG_LINE);
        if (!match) {
            const split = splitProse(source, activeSpeakers);
            const hasSpeakerSplit = split.some(entry => entry.tag === 'say');
            const last = lines[lines.length - 1];
            if (hasSpeakerSplit) {
                for (const entry of split) {
                    if (entry.tag === 'say' && (entry.speaker === 'pc' || entry.speaker === 'player')) {
                        pushPlayerLine(entry.text, entry.expression);
                    } else {
                        lines.push(entry);
                    }
                }
            } else if (last && !sawBlank) {
                last.text = clean(`${last.text} ${source}`);
            } else {
                lines.push(...split);
            }
            sawBlank = false;
            continue;
        }
        sawBlank = false;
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
        if (tag === 'player' || tag === 'pc') {
            const exprMatch = head.match(EXPR_HEAD);
            pushPlayerLine(body, exprMatch?.[1] ?? '');
            continue;
        }
        if (tag === 'say') {
            const say = head.match(SAY_HEAD);
            const named = say ? clean(say[1]).toLowerCase() : '';
            const slugged = named.replace(/\s+/g, '-');
            const speaker = Object.hasOwn(aliases, named)
                ? aliases[named]
                : (Object.hasOwn(aliases, slugged) ? aliases[slugged] : named);
            if (speaker === 'pc' || speaker === 'player') {
                pushPlayerLine(body, say?.[2] ?? '');
                continue;
            }
            if (silenced.includes(speaker)) {
                flags.push('silenced-speaker');
                continue;
            }
            const known = Object.hasOwn(speakers, speaker) ? speakers[speaker] : null;
            if (!known) {
                flags.push('unknown-speaker');
                continue;
            }
            if (known.alive === false) {
                flags.push('dead-speaker');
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
            if (kaomoji === 'none') {
                if (hasAnyFaceGlyph(value)) flags.push('kaomoji');
                value = stripKaomoji(value, true);
            } else if (kaomoji === 'sparing') {
                value = clean(value.replace(KAOMOJI_RE, face => (kaomojiKept++ < 1 ? face : '')));
            }
        } else if (kaomoji === 'none') {
            if (hasAnyFaceGlyph(value)) {
                flags.push('kaomoji');
                value = stripKaomoji(value, true);
            }
        } else if (line.tag === 'say' && kaomojiInDialogue && hostSpeakers.has(line.speaker)) {
            // House GM Beau keeps expressive kaomojis in his own spoken lines.
            value = clean(value);
        } else if (line.tag === 'narrate' && kaomojiOnHostNarration) {
            // House GM Beau may keep expressive kaomojis in narration beats (capped per line).
            let keptHere = 0;
            value = clean(value.replace(KAOMOJI_RE, face => (keptHere++ < 2 ? face : '')));
        } else if (hasKaomoji(value)) {
            flags.push('kaomoji');
            value = stripKaomoji(value, false);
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
        if (line.tag === 'player') return `@say pc (${line.expression ?? 'neutral'}): ${line.text}`;
        return `@${line.tag}: ${line.text}`;
    }).join('\n');
}

/** Plain reading text: one paragraph per line, speakers named, asides bracketed. */
export function plainNarration(lines, names = {}) {
    return (lines ?? []).map(line => {
        if (line.tag === 'say') return `${names[line.speaker] ?? line.speaker}: ${line.text}`;
        if (line.tag === 'player') return `${names.pc ?? 'You'}: ${line.text}`;
        if (line.tag === 'aside') return /^\(.*\)$/.test(line.text) ? line.text : `(${line.text})`;
        return line.text;
    }).join('\n\n');
}
