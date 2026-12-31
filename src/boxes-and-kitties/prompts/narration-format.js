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
import { generatedNpcName, stripNpcNamePrefix } from '../../../public/scripts/boxes-and-kitties/shared/display-names.js';

export const EXPRESSIONS = Object.freeze([
    'neutral', 'pleased', 'smug', 'flustered', 'worried', 'shocked',
    'wince', 'grim', 'laughing', 'thinking', 'proud', 'mourning',
]);

const EXPRESSION_SET = new Set(EXPRESSIONS);

export const EXPRESSION_ALIASES = Object.freeze({
    // neutral
    calm: 'neutral', composed: 'neutral', guarded: 'neutral', measured: 'neutral',
    quiet: 'neutral', steady: 'neutral', flat: 'neutral', stoic: 'neutral',
    reserved: 'neutral', deadpan: 'neutral', even: 'neutral', watchful: 'neutral',
    serene: 'neutral', blank: 'neutral', matter: 'neutral', cool: 'neutral',
    // pleased
    happy: 'pleased', warm: 'pleased', smiling: 'pleased', smile: 'pleased',
    gentle: 'pleased', soft: 'pleased', kind: 'pleased', relieved: 'pleased',
    content: 'pleased', glad: 'pleased', cheerful: 'pleased', bright: 'pleased',
    hopeful: 'pleased', fond: 'pleased', affectionate: 'pleased', friendly: 'pleased',
    grateful: 'pleased', encouraging: 'pleased', tender: 'pleased', approving: 'pleased',
    // smug
    cocky: 'smug', teasing: 'smug', playful: 'smug', sly: 'smug',
    mischievous: 'smug', impish: 'smug', cunning: 'smug', dry: 'smug',
    wry: 'smug', sardonic: 'smug', cheeky: 'smug', confident: 'smug',
    knowing: 'smug', amused: 'smug', smirk: 'smug', smirking: 'smug',
    // flustered
    blushing: 'flustered', embarrassed: 'flustered', shy: 'flustered', sheepish: 'flustered',
    awkward: 'flustered', bashful: 'flustered', timid: 'flustered', rattled: 'flustered',
    abashed: 'flustered', stammering: 'flustered', nervouslaugh: 'flustered',
    // worried
    nervous: 'worried', anxious: 'worried', concerned: 'worried', wary: 'worried',
    uneasy: 'worried', tense: 'worried', hesitant: 'worried', fearful: 'worried',
    afraid: 'worried', scared: 'worried', panicked: 'worried', fretful: 'worried',
    troubled: 'worried', apprehensive: 'worried', cautious: 'worried', alarmed: 'worried',
    dread: 'worried', unsure: 'worried', urgent: 'worried',
    // shocked
    surprised: 'shocked', startled: 'shocked', stunned: 'shocked', astonished: 'shocked',
    astounded: 'shocked', aghast: 'shocked', wideeyed: 'shocked', disbelief: 'shocked',
    gasping: 'shocked', amazed: 'shocked', speechless: 'shocked', bewildered: 'shocked',
    // wince
    wincing: 'wince', pained: 'wince', hurt: 'wince', cringing: 'wince',
    flinching: 'wince', injured: 'wince', grimacing: 'wince', groaning: 'wince',
    strained: 'wince', exhausted: 'wince', weary: 'wince', tired: 'wince',
    staggered: 'wince', bruised: 'wince',
    // grim
    determined: 'grim', serious: 'grim', stern: 'grim', angry: 'grim',
    furious: 'grim', fierce: 'grim', cold: 'grim', hard: 'grim',
    sharp: 'grim', glaring: 'grim', scowling: 'grim', hostile: 'grim',
    intense: 'grim', grave: 'grim', solemn: 'grim', focused: 'grim',
    resolute: 'grim', defiant: 'grim', menacing: 'grim', bitter: 'grim',
    annoyed: 'grim', irritated: 'grim', frustrated: 'grim', suspicious: 'grim',
    growling: 'grim', snarling: 'grim', sternly: 'grim',
    // laughing
    laugh: 'laughing', chuckling: 'laughing', chuckle: 'laughing', grinning: 'laughing',
    giggling: 'laughing', delighted: 'laughing', elated: 'laughing', ecstatic: 'laughing',
    joyful: 'laughing', jubilant: 'laughing', gleeful: 'laughing', beaming: 'laughing',
    excited: 'laughing', enthusiastic: 'laughing', triumphant: 'laughing',
    // thinking
    thoughtful: 'thinking', curious: 'thinking', puzzled: 'thinking', confused: 'thinking',
    pondering: 'thinking', musing: 'thinking', intrigued: 'thinking', reflective: 'thinking',
    skeptical: 'thinking', sceptical: 'thinking', quizzical: 'thinking', questioning: 'thinking',
    calculating: 'thinking', studious: 'thinking', considering: 'thinking', doubtful: 'thinking',
    // proud
    boastful: 'proud', dignified: 'proud', stately: 'proud', noble: 'proud',
    heroic: 'proud', regal: 'proud', commanding: 'proud', bold: 'proud',
    brave: 'proud', honoured: 'proud', honored: 'proud', satisfied: 'proud',
    // mourning
    sad: 'mourning', sorrowful: 'mourning', grieving: 'mourning', melancholy: 'mourning',
    sombre: 'mourning', somber: 'mourning', regretful: 'mourning', guilty: 'mourning',
    remorseful: 'mourning', heartbroken: 'mourning', tearful: 'mourning', crying: 'mourning',
    dejected: 'mourning', forlorn: 'mourning', wistful: 'mourning', subdued: 'mourning',
    downcast: 'mourning', heavy: 'mourning',
});

export const EXPRESSION_LIST_TEXT = EXPRESSIONS.join(', ');

export const CHARACTER_NAME_GUIDANCE = 'Use each character\'s name exactly as given in the story. Never add role prefixes such as Npc-, Character- or Cast- to names in prose or when introducing someone. In @say and @aside, use the exact supplied speaker ID for an established character, even if that ID contains a prefix; use only the character\'s name for someone new.';

export const EXPRESSION_GUIDANCE = [
    `Supported expressions (${EXPRESSIONS.length}): ${EXPRESSION_LIST_TEXT}.`,
    'Pick specific, varied expressions that match the beat rather than defaulting to (neutral) every time: use them for spoken lines (@say id (expression):), player lines (@pc (expression):), GM narration (@narrate (expression):) and asides (@aside (expression): or @aside id (expression):).',
    CHARACTER_NAME_GUIDANCE,
].join('\n');

/**
 * Normalises a raw expression string into one of the 12 canonical expressions,
 * mapping common aliases (e.g. nervous -> worried, furious -> grim, soft -> pleased)
 * and falling back cleanly when unrecognised.
 */
export function normaliseExpression(raw, fallback = 'neutral') {
    const cleaned = String(raw ?? '').toLowerCase().replace(/^[^a-z]+|[^a-z]+$/g, '').trim();
    if (!cleaned) return fallback;
    if (EXPRESSION_SET.has(cleaned)) return cleaned;
    if (Object.hasOwn(EXPRESSION_ALIASES, cleaned)) return EXPRESSION_ALIASES[cleaned];
    const compact = cleaned.replace(/[\s_-]+/g, '');
    if (EXPRESSION_SET.has(compact)) return compact;
    if (Object.hasOwn(EXPRESSION_ALIASES, compact)) return EXPRESSION_ALIASES[compact];
    const words = cleaned.split(/[\s_-]+/).filter(Boolean);
    for (let i = words.length - 1; i >= 0; i -= 1) {
        const w = words[i];
        if (EXPRESSION_SET.has(w)) return w;
        if (Object.hasOwn(EXPRESSION_ALIASES, w)) return EXPRESSION_ALIASES[w];
    }
    return fallback;
}

// The 16,384-token output floor holds about this many characters. It is a
// runaway guard, not a length target: length comes from the turn length
// setting and the prompt, so a normal reply is never cut. Finite so it
// survives JSON in saved policies (Infinity would serialise to null).
export const NARRATION_CEILING_CHARS = 65536;

export const NARRATION_LIMITS = Object.freeze({
    minChars: 60,
    maxChars: NARRATION_CEILING_CHARS,
    epitaphChars: 120,
    asidesPerTurn: NARRATION_CEILING_CHARS,
    characterAsidesPerTurn: NARRATION_CEILING_CHARS,
    playerLinesPerTurn: NARRATION_CEILING_CHARS,
    playerLineChars: NARRATION_CEILING_CHARS,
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
const SAY_HEAD = /^([\p{L}\p{N}][\p{L}\p{M}\p{N} _'.\u2019\u2013\u2014-]{0,79}?)(?:\s*\(\s*([a-z][a-z -]{0,28})\s*\))?$/iu;
const REVERSED_SAY_HEAD = /^\(\s*([a-z][a-z -]{0,28})\s*\)\s+([\p{L}\p{N}][\p{L}\p{M}\p{N} _'.\u2019\u2013\u2014-]{0,79})$/iu;
const EXPR_HEAD = /^(?:(?:pc|player)\s*)?(?:\(\s*([a-z][a-z -]{0,28})\s*\))?$/i;
const EXPR_ONLY_HEAD = /^\(\s*([a-z][a-z -]{0,28})\s*\)$/i;
const THINK_BLOCK = /<(think|thinking|reasoning)>[\s\S]*?<\/\1>/gi;
const OPEN_THINK = /<(?:think|thinking|reasoning)>[\s\S]*$/i;
const REASONING_LEAD = /^\s*(?:okay|ok|alright|so|hmm)[,.]?\s+(?:the user|let me|i need|i should|i will|i'll|we need|first)\b/i;
const CHOICE_ITEM = /^\s*(?:[-*]\s*)?(?:\d{1,2}[.):]|\[\d{1,2}\]|option\s+\d)\s+\S/i;
const ASKS_PLAYER = 'what (?:(?:do|will) you do|(?:would you like|do you want) to do)|what(?: is|[\'\u2019]s) (?:your next move|the plan)|what now';
const HANDOVER_WORDS = `${ASKS_PLAYER}|(?:it(?: is|['\u2019]s) )?your (?:call|move)|the choice is yours`;
const CUE_LEAD = '(?:(?:so|now|and|well),?\\s+)?';
const ADDRESS_WORD = '[\\p{L}\\p{M}]+(?:[’\'-][\\p{L}\\p{M}]+)*';
const ADDRESS = `(?:,\\s*${ADDRESS_WORD}(?: +${ADDRESS_WORD}){0,2})?`;
const NARRATED_WAIT = '(?:[\\p{L}]+|all eyes|the others) (?:waits? for (?:you|your (?:answer|response|decision|move)|the player)|looks? (?:at|to) (?:you|the player)(?: expectantly| for (?:an answer|a response))?)';
// Each masked kaomoji is one private-use character.
const FACE = '\\s*[\\uE000-\\uF8FF]';
const CUE_END = `(?:(?:${FACE})*\\s*[.?!~\u2026]+|(?:${FACE})+)(?:${FACE})*`;
const ASKED = `(?:(?:${FACE})*\\s*[?!]+(?:${FACE})*|(?:${FACE})+$)`;
const INLINE_NARRATED_CUE = new RegExp(`\\b${CUE_LEAD}(?:${ASKS_PLAYER})(?: now| next)?${ADDRESS}${ASKED}`, 'giu');
const WELL_QUESTION = `well(?:${FACE})*\\?+(?:${FACE})*`;
const SPOKEN_CUE = new RegExp(`\\b(?:${CUE_LEAD}(?:${HANDOVER_WORDS})(?: now| next)?${ADDRESS}(?:${CUE_END})?|${WELL_QUESTION})$`, 'iu');
const NARRATED_CUE = new RegExp(`\\b(?:${CUE_LEAD}(?:(?:${HANDOVER_WORDS})(?: now| next)?${ADDRESS}|${NARRATED_WAIT})(?:${CUE_END})?|${WELL_QUESTION}|${CUE_LEAD}(?:${ASKS_PLAYER}) [^.!?"'“”‘’*_]+${ASKED})$`, 'iu');
const NARRATIVE_QUOTES = /"[^"]*"|“[^”]*”|(?<![\p{L}\p{N}])'[^'\n]*(?:'(?=[\p{L}\p{N}])[^'\n]*)*'|‘[^’\n]*(?:’(?=[\p{L}\p{N}])[^’\n]*)*’|(\*{1,3}|_{1,3})[^\n]+?\1/gu;
const SENTENCE_END = new RegExp(`(?:^|[.!?~\u2026]["\u201D'\u2019)\\]*_]*)(?:${FACE})*$`);
const FACE_LAST = new RegExp(`${FACE}$`);
const PAIRS = { '"': '"', '\u201D': '\u201C', '\'': '\'', '\u2019': '\u2018', ')': '(', ']': '[', '*': '*', _: '_' };
const OPENERS = /["\u201C'\u2018([*_]+$/;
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

function cutInlineNarratedCue(text) {
    const quotes = [...text.matchAll(NARRATIVE_QUOTES)];
    const cut = text.replace(INLINE_NARRATED_CUE, (match, offset) => {
        const before = text.slice(0, offset);
        if (quotes.some(quote => quote.index <= offset && offset < quote.index + quote[0].length)) return match;
        return SENTENCE_END.test(before.trimEnd()) ? '' : match;
    });
    return cut === text ? text : clean(cut).replace(/[\s,;:-]+$/, '.');
}

/** Finds the cue inside closing marks: brackets and asterisks, and in speech the quotation marks too. */
function cutClosingCue(line, text) {
    const closers = line.tag === 'narrate' ? '[)\\]*_]' : '["\u201D\'\u2019)\\]*_]';
    let mark = new RegExp(`(?:\\s*${closers}(?:${FACE})*)+$`).exec(text)?.[0] ?? '';
    const words = text.slice(0, text.length - mark.length);
    const cue = (line.tag === 'narrate' ? NARRATED_CUE : SPOKEN_CUE).exec(words);
    if (!cue) return text;
    if (line.tag === 'narrate' && [...text.matchAll(NARRATIVE_QUOTES)].some(quote => (
        cue.index > quote.index + (quote[1]?.length ?? 1) && cue.index < quote.index + quote[0].length
    ))) return text;
    let left = words.slice(0, cue.index);
    const before = left.replace(OPENERS, '');
    if (before && !/\s$/.test(before) && !FACE_LAST.test(before)) return text;
    // A kaomoji can close a sentence by itself, but only before a new one, which starts with a capital.
    const open = before.trimEnd();
    if (!SENTENCE_END.test(open) && !(FACE_LAST.test(open) && /^\p{Lu}/u.test(cue[0]))) return text;
    left = left.trimEnd();
    // Marks that held nothing but the cue go with it, along with a kaomoji after them.
    for (let pair = PAIRS[mark.trim()[0]]; pair && left.endsWith(pair) && /(?:^|[\s"\u201C'\u2018([*_\uE000-\uF8FF])$/.test(left.slice(0, -1)); pair = PAIRS[mark.trim()[0]]) {
        left = left.slice(0, -1).trimEnd();
        mark = mark.trim().slice(1).replace(new RegExp(`^(?:${FACE})+`), '');
    }
    return left && left + mark.replace(/^ +(?=[^ \uE000-\uF8FF])/, '');
}

function maskFaces(text) {
    const faces = [];
    const masked = text.replace(KAOMOJI_RE, match => {
        const end = /[?!]*$/.exec(match)[0];
        return String.fromCharCode(0xE000 + faces.push(match.slice(0, match.length - end.length)) - 1) + end;
    });
    return { masked, restore: value => value.replace(/[\uE000-\uF8FF]/g, mark => faces[mark.charCodeAt(0) - 0xE000] ?? mark) };
}

/** Removes trailing handovers while keeping genuine questions earlier in the scene. */
export function stripHandover(lines) {
    let closing = true;
    const out = lines.slice();
    for (let index = out.length - 1; index >= 0; index -= 1) {
        const line = out[index];
        const { masked, restore } = maskFaces(line.text);
        let text = masked;
        for (let before = null; before !== text;) {
            before = text;
            if (closing) text = cutClosingCue(line, text);
            if (line.tag === 'narrate') text = cutInlineNarratedCue(text);
        }
        if (text !== masked) out[index] = /[\p{L}\p{N}]/u.test(text) ? { ...line, text: restore(text) } : null;
        if (out[index] && line.tag !== 'aside') closing = false;
    }
    if (out.every((line, index) => line === lines[index])) return lines;
    return out.filter(Boolean);
}

export function stripHandoverText(text, tag = 'say') {
    return stripHandover([{ tag, text }])[0]?.text ?? '';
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

export function parseSpeakerHead(head) {
    const trimmed = clean(head);
    if (!trimmed) return { rawSpeaker: '', rawExpr: '' };
    const reversed = trimmed.match(REVERSED_SAY_HEAD);
    if (reversed) return { rawSpeaker: clean(reversed[2]), rawExpr: clean(reversed[1]) };
    const exprOnly = trimmed.match(EXPR_ONLY_HEAD);
    if (exprOnly) return { rawSpeaker: '', rawExpr: clean(exprOnly[1]) };
    const standard = trimmed.match(SAY_HEAD);
    if (standard) return { rawSpeaker: clean(standard[1]), rawExpr: clean(standard[2] ?? '') };
    return { rawSpeaker: trimmed, rawExpr: '' };
}

/**
 * Resolves a speaker token from @say or @aside heads against aliases, exact speaker IDs,
 * and case-insensitive display names or first words.
 */
export function resolveSpeaker(rawName, { speakers = {}, aliases = {}, names = {} } = {}) {
    const named = speakerNameKey(rawName);
    if (!named) return '';
    const slugged = named.replace(/\s+/g, '-');
    if (Object.hasOwn(aliases, named)) return aliases[named];
    if (Object.hasOwn(aliases, slugged)) return aliases[slugged];
    for (const [aliasKey, aliasTarget] of Object.entries(aliases ?? {})) {
        const lower = speakerNameKey(aliasKey);
        if (lower === named || lower === slugged) return aliasTarget;
    }
    if (named === 'pc' || named === 'player') return 'pc';
    if (Object.hasOwn(speakers, named)) return named;
    if (Object.hasOwn(speakers, slugged)) return slugged;
    for (const id of Object.keys(speakers ?? {})) {
        const lower = id.toLowerCase();
        if (lower === named || lower === slugged) return id;
    }
    const nameEntries = [];
    for (const [id, rawDisplay] of Object.entries(names ?? {})) {
        const display = speakerNameKey(rawDisplay);
        if (display) nameEntries.push([id, display]);
    }
    for (const [id, info] of Object.entries(speakers ?? {})) {
        const display = speakerNameKey(info?.name);
        if (display && !nameEntries.some(([existing]) => existing === id)) {
            nameEntries.push([id, display]);
        }
    }
    for (const [id, display] of nameEntries) {
        if (display === named) return id;
    }
    // Repair model-added prefixes only after checking exact IDs and names.
    // Do not guess from a partial name or choose between distinct actors.
    const unprefixed = speakerNameKey(stripNpcNamePrefix(named));
    const repairedIds = new Set();
    const bareSlug = unprefixed.replace(/\s+/g, '-');
    if (unprefixed !== named && !RESERVED_SPEAKERS.has(bareSlug)) {
        for (const id of Object.keys(speakers)) {
            if (id.toLowerCase() === bareSlug) repairedIds.add(Object.hasOwn(aliases, id) ? aliases[id] : id);
        }
    }
    for (const [id, display] of nameEntries) {
        if (id === 'pc' || id === 'player') continue;
        const bareDisplay = speakerNameKey(stripNpcNamePrefix(display));
        if ((unprefixed !== named || bareDisplay !== display) && bareDisplay === unprefixed) {
            repairedIds.add(Object.hasOwn(aliases, id) ? aliases[id] : id);
        }
    }
    if (repairedIds.size > 1) return null;
    if (repairedIds.size === 1) return [...repairedIds][0];
    if (unprefixed !== named) return named;
    for (const [id, display] of nameEntries) {
        const firstWord = display.split(/\s+/)[0];
        if (firstWord && firstWord === named) return id;
    }
    return named;
}

const RESERVED_SPEAKERS = new Set(['gm', 'pc', 'player', 'narrator', 'narration', 'gm-avatar', 'npc-gm-avatar']);

function speakerNameKey(value) {
    return clean(value).normalize('NFC').toLowerCase();
}

/** A speaker the story names for the first time: an id from the name, never a reserved one. */
export function newSpeakerOf(rawName, { speakers = {}, establishedNames = [] } = {}) {
    const name = generatedNpcName(rawName).slice(0, 60).trim();
    const id = name.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
    if (!id || !/\p{L}/u.test(name) || RESERVED_SPEAKERS.has(id) || Object.hasOwn(speakers, id)) return null;
    if (establishedNames.some(existing => speakerNameKey(stripNpcNamePrefix(existing)) === speakerNameKey(name))) return null;
    return { id, name };
}

/**
 * Parses model output into typed lines.
 * @param {string} text
 * @param {{speakers?: Record<string, {alive?: boolean, name?: string}>, names?: Record<string, string>,
 *   kaomoji?: 'none'|'sparing'|'frequent', asidesPerTurn?: number, characterAsidesPerTurn?: number,
 *   maxChars?: number, epilogue?: boolean, aliases?: Record<string, string>, silenced?: string[]}} [options]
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
        characterAsidesPerTurn = NARRATION_LIMITS.characterAsidesPerTurn,
        maxChars = NARRATION_LIMITS.maxChars,
        epilogue = false,
        aliases = {},
        silenced = [],
        writeForPlayer = false,
        spoken = '',
        newSpeakers = false,
        establishedNames = [],
        playerLinesPerTurn = NARRATION_LIMITS.playerLinesPerTurn,
        playerLineChars = NARRATION_LIMITS.playerLineChars,
        maxLines = NARRATION_CEILING_CHARS,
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
        const trimmedBody = clean(rawBody).slice(0, playerLineChars);
        if (!trimmedBody) return;
        if (spoken && isPlayerSpokenEcho(trimmedBody, spoken)) {
            flags.push('pc-echo');
            return;
        }
        if (playerLines >= playerLinesPerTurn) {
            flags.push('pc-over-limit');
            return;
        }
        playerLines += 1;
        const expression = normaliseExpression(rawExpr, 'neutral');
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
        if (tag === 'narrate') {
            const exprMatch = head ? head.match(EXPR_ONLY_HEAD) : null;
            const expression = exprMatch?.[1] ? normaliseExpression(exprMatch[1], '') : '';
            lines.push(expression ? { tag: 'narrate', expression, text: body } : { tag: 'narrate', text: body });
            continue;
        }
        if (tag === 'aside') {
            if (!head) {
                lines.push({ tag: 'aside', text: body });
                continue;
            }
            const parsedHead = parseSpeakerHead(head);
            if (!parsedHead.rawSpeaker) {
                const expression = parsedHead.rawExpr ? normaliseExpression(parsedHead.rawExpr, '') : '';
                lines.push(expression ? { tag: 'aside', expression, text: body } : { tag: 'aside', text: body });
                continue;
            }
            const speaker = resolveSpeaker(parsedHead.rawSpeaker, { speakers, aliases, names });
            if ((speaker === 'gm' || speaker === 'narrator') && !Object.hasOwn(speakers, speaker)) {
                const expression = parsedHead.rawExpr ? normaliseExpression(parsedHead.rawExpr, '') : '';
                lines.push(expression ? { tag: 'aside', expression, text: body } : { tag: 'aside', text: body });
                continue;
            }
            if (speaker === 'pc' || speaker === 'player') {
                if (!writeForPlayer) {
                    flags.push('pc-say');
                    continue;
                }
                const expression = normaliseExpression(parsedHead.rawExpr, 'neutral');
                lines.push({ tag: 'aside', speaker: 'pc', expression, text: body });
                continue;
            }
            if (silenced.includes(speaker)) {
                flags.push('silenced-speaker');
                continue;
            }
            const known = Object.hasOwn(speakers, speaker) ? speakers[speaker] : null;
            if (!known) {
                flags.push('aside-unknown-speaker');
                lines.push({ tag: 'narrate', text: body });
                continue;
            }
            if (known.alive === false) {
                flags.push('dead-speaker');
                continue;
            }
            const expression = normaliseExpression(parsedHead.rawExpr, 'neutral');
            lines.push({ tag: 'aside', speaker, ...(known.savedName ? { speakerName: known.savedName } : {}), expression, text: body });
            continue;
        }
        if (tag === 'player' || tag === 'pc') {
            const exprMatch = head.match(EXPR_HEAD);
            pushPlayerLine(body, exprMatch?.[1] ?? '');
            continue;
        }
        if (tag === 'say') {
            const parsedHead = parseSpeakerHead(head);
            const speaker = resolveSpeaker(parsedHead.rawSpeaker, { speakers, aliases, names });
            if (speaker === 'pc' || speaker === 'player') {
                pushPlayerLine(body, parsedHead.rawExpr);
                continue;
            }
            if (silenced.includes(speaker)) {
                flags.push('silenced-speaker');
                continue;
            }
            const known = Object.hasOwn(speakers, speaker) ? speakers[speaker] : null;
            const newcomer = speaker && !known && newSpeakers
                ? newSpeakerOf(parsedHead.rawSpeaker, { speakers, establishedNames })
                : null;
            if (newcomer) {
                // An own world meets new people mid-story: keep the line under the name spoken.
                const expression = normaliseExpression(parsedHead.rawExpr, 'neutral');
                lines.push({ tag: 'say', speaker: newcomer.id, speakerName: newcomer.name, expression, text: body });
                continue;
            }
            if (!known) {
                flags.push('unknown-speaker');
                continue;
            }
            if (known.alive === false) {
                flags.push('dead-speaker');
                continue;
            }
            const expression = normaliseExpression(parsedHead.rawExpr, 'neutral');
            lines.push({ tag: 'say', speaker, ...(known.savedName ? { speakerName: known.savedName } : {}), expression, text: body });
            continue;
        }
        flags.push('unknown-tag');
        lines.push({ tag: 'narrate', text: body });
    }

    let gmAsides = 0;
    let characterAsides = 0;
    let kaomojiKept = 0;
    const kept = [];
    for (const line of lines) {
        let value = line.text;
        if (line.tag === 'aside' && !line.speaker) {
            gmAsides += 1;
            if (gmAsides > asidesPerTurn) {
                flags.push('aside-over-limit');
                continue;
            }
            if (kaomoji === 'none') {
                if (hasAnyFaceGlyph(value)) flags.push('kaomoji');
                value = stripKaomoji(value, true);
            } else if (kaomoji === 'sparing') {
                value = clean(value.replace(KAOMOJI_RE, face => (kaomojiKept++ < 1 ? face : '')));
            }
        } else if (line.tag === 'aside' && line.speaker) {
            characterAsides += 1;
            if (characterAsides > characterAsidesPerTurn) {
                flags.push('aside-over-limit');
                continue;
            }
            if (kaomoji === 'none') {
                if (hasAnyFaceGlyph(value)) {
                    flags.push('kaomoji');
                    value = stripKaomoji(value, true);
                }
            } else if (kaomojiInDialogue && hostSpeakers.has(line.speaker)) {
                value = clean(value);
            } else if (hasKaomoji(value)) {
                flags.push('kaomoji');
                value = stripKaomoji(value, false);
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
        if (fitted.length >= maxLines) {
            flags.push('too-many-lines');
            break;
        }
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
    const ended = stripHandover(fitted);
    if (ended !== fitted) flags.push('what-next');
    total = ended.reduce((sum, line) => sum + line.text.length, 0);
    const ok = ended.some(line => line.tag === 'narrate');
    return { lines: ended, epitaph, flags: [...new Set(flags)], ok, chars: total };
}

/** Writes typed lines back in the tagged format. */
export function renderLines(lines) {
    return (lines ?? []).map(line => {
        if (line.tag === 'say') return `@say ${line.speakerName ?? line.speaker} (${line.expression ?? 'neutral'}): ${line.text}`;
        if (line.tag === 'player') return `@say pc (${line.expression ?? 'neutral'}): ${line.text}`;
        if (line.tag === 'aside' && line.speaker) return `@aside ${line.speaker} (${line.expression ?? 'neutral'}): ${line.text}`;
        if (line.tag === 'aside' && line.expression) return `@aside (${line.expression}): ${line.text}`;
        if (line.tag === 'narrate' && line.expression) return `@narrate (${line.expression}): ${line.text}`;
        return `@${line.tag}: ${line.text}`;
    }).join('\n');
}

/** Plain reading text: one paragraph per line, speakers named, asides bracketed. */
export function plainNarration(lines, names = {}) {
    return (lines ?? []).map(line => {
        if (line.tag === 'say') return `${names[line.speaker] ?? line.speakerName ?? line.speaker}: ${line.text}`;
        if (line.tag === 'player') return `${names.pc ?? 'You'}: ${line.text}`;
        if (line.tag === 'aside' && line.speaker) {
            const who = line.speaker === 'pc' ? (names.pc ?? 'You') : (names[line.speaker] ?? line.speaker);
            const body = /^\(.*\)$/.test(line.text) ? line.text : `(${line.text})`;
            return `${who}: ${body}`;
        }
        if (line.tag === 'aside') return /^\(.*\)$/.test(line.text) ? line.text : `(${line.text})`;
        return line.text;
    }).join('\n\n');
}
