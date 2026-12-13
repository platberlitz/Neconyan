// Pure DOM-free message bubble theme and automatic comic speech cue classifier.
// Shared by browser views (Book pages, Classic scroll, Chronicle, Table Studio) and Node tests.

export const BUBBLE_THEMES = Object.freeze([
    'storybook',
    'classic-vn',
    'crisp-pill',
    'comic-manga',
    'parchment',
]);

export const BUBBLE_TONES = Object.freeze([
    'normal',
    'exclaim',
    'question',
    'whisper',
    'thought',
    'callout',
]);

export const AUTO_COMIC_MODES = Object.freeze(['auto', 'on', 'off']);

export function normalizeBubbleTheme(value) {
    return BUBBLE_THEMES.includes(value) ? value : 'storybook';
}

export function normalizeAutoComic(value) {
    if (value === true) return 'on';
    if (value === false) return 'off';
    return AUTO_COMIC_MODES.includes(value) ? value : 'auto';
}

export const normalizeAutoComicMode = normalizeAutoComic;

// Owner decision v5-q4-comic-cues: ON by default in Comic/Manga; opt-in ('on') elsewhere.
export function isAutoComicEnabled(input = {}) {
    const theme = normalizeBubbleTheme(input?.theme ?? input?.bubble?.theme);
    const mode = normalizeAutoComicMode(input?.autoComic ?? input?.bubble?.autoComic);
    if (mode === 'on') return true;
    if (mode === 'off') return false;
    return theme === 'comic-manga';
}

const NON_DIALOGUE_TAGS = new Set(['narrate', 'narration', 'report', 'rule', 'ruling', 'system', 'notice', 'clock']);
const QUOTE_PAIRS = Object.freeze([['"', '"'], ['\'', '\''], ['\u201c', '\u201d'], ['\u2018', '\u2019'], ['\u00ab', '\u00bb'], ['\u300c', '\u300d'], ['\u300e', '\u300f']]);
const TRAILING_CLOSERS = /[\s"'`)\]\u201d\u2019\u00bb\u300d\u300f*_~]+$/u;
const KAOMOJI_RE = /(?:\s*(?:\([^()]{1,28}\)|\[[^[\]]{1,24}\]|\uff08[^\uff08\uff09]{1,28}\uff09)[\u0080-\uffff/\\*^~._-]{0,4}|(?:\s+|^)(?:[:;=8xX][-^o']?[)D(\][pP/\\|3*oO]|T[_.-]T|[-^>_][_.oO][-^<_]|o\/|\\o|\\o\/|uwu|owo|UwU|OwO))$/u;
const URL_TAIL_RE = /(?:https?:\/\/|www\.|mailto:)\S+$/i;
const INLINE_CODE_RE = /`[^`]*`/g;
const WHISPER_PREFIX_RE = /^(?:psst+|shh+|hush|whisper(?:s|ed|ing)?[:,\s-]|under (?:my|her|his|their) breath[:,\s-]|quietly[:,\s-]|softly[:,\s-])/i;
const WHISPER_STAGE_RE = /^\s*(?:\((?:whispers?|quietly|softly|aside|sotto voce|mutters?)\)|\[(?:whispers?|quietly|softly|aside|mutters?)\])\s*/i;
const THOUGHT_PREFIX_RE = /^(?:(?:i|he|she|they)\s+think(?:s)?[:,\s-]|thinks?[:,\s-]|inner thought[:,\s-]|hmm+[.,\s])/i;
const THOUGHT_STAGE_RE = /^\s*(?:\((?:thinks?|thinking|internally|to (?:self|himself|herself|themselves))\)|\[(?:thinks?|thinking|internally)\])\s*/i;
const CALLOUT_PREFIX_RE = /^(?:alert|warning|attention|roll for|initiative|boss|danger|critical|ambush|alarm|hazard)\s*[:!-]/i;

function unwrapPairedQuotes(text) {
    let cur = text.trim();
    for (let i = 0; i < 3; i += 1) {
        let changed = false;
        for (const [open, close] of QUOTE_PAIRS) {
            if (cur.length > open.length + close.length && cur.startsWith(open) && cur.endsWith(close)) {
                cur = cur.slice(open.length, cur.length - close.length).trim();
                changed = true;
                break;
            }
        }
        if (!changed) break;
    }
    return cur;
}

function stripTrailingKaomoji(text) {
    let cur = text.trim();
    for (let i = 0; i < 3; i += 1) {
        const next = cur.replace(KAOMOJI_RE, '').trim();
        if (next === cur) break;
        cur = next;
    }
    return cur;
}

function isWholeParenthetical(text) {
    const t = text.trim();
    if (t.length < 4 || t.length > 260) return false;
    const pairs = [['(', ')'], ['\uff08', '\uff09']];
    for (const [open, close] of pairs) {
        if (!t.startsWith(open) || !t.endsWith(close)) continue;
        let depth = 0;
        let balanced = true;
        for (let i = 0; i < t.length; i += 1) {
            if (t[i] === open) depth += 1;
            else if (t[i] === close) {
                depth -= 1;
                if (depth === 0 && i < t.length - 1) {
                    balanced = false;
                    break;
                }
            }
        }
        if (balanced && depth === 0) return /[A-Za-z\u00c0-\u024f\u0400-\u04ff\u3040-\u30ff\u4e00-\u9fff]{2}/.test(t.slice(1, -1));
    }
    return false;
}

function extractClosingPunctuation(rawText) {
    const cleaned = stripTrailingKaomoji(unwrapPairedQuotes(String(rawText || '').replace(INLINE_CODE_RE, ' ').trim()));
    if (!cleaned || URL_TAIL_RE.test(cleaned)) return '';
    const trimmed = cleaned.replace(TRAILING_CLOSERS, '').trim();
    if (!trimmed || URL_TAIL_RE.test(trimmed)) return '';
    const match = trimmed.match(/([!?？！؟]+)$/);
    if (!match) return '';
    const before = trimmed.slice(0, trimmed.length - match[1].length);
    if (!before || /@[A-Za-z0-9_-]+$/.test(before) || /(?:https?:\/\/|www\.)\S*$/i.test(before)) return '';
    return match[1];
}

export function classifyBubbleToneDetail(beatOrText, options = {}) {
    const beat = typeof beatOrText === 'string' ? { text: beatOrText } : (beatOrText || {});
    const text = String(beat.text ?? '').trim();
    const tag = String(beat.tag ?? options.tag ?? '').trim().toLowerCase();
    const kind = String(beat.kind ?? options.kind ?? '').trim().toLowerCase();
    const role = String(beat.speaker?.role ?? beat.role ?? options.role ?? '').trim().toLowerCase();
    const expression = String(beat.speaker?.expression ?? beat.expression ?? options.expression ?? '').trim().toLowerCase();
    const normal = { tone: 'normal', mixed: false };
    if (!text) return normal;
    if (kind === 'ruling' || kind === 'rules' || kind === 'report' || kind === 'system' || kind === 'notice') return normal;
    if (NON_DIALOGUE_TAGS.has(tag)) return normal;
    if (tag === 'callout' || tag === 'warning' || tag === 'alert') return { tone: 'callout', mixed: false };
    if (role === 'gm' && CALLOUT_PREFIX_RE.test(unwrapPairedQuotes(text))) return { tone: 'callout', mixed: false };
    if (tag === 'thought' || tag === 'think' || tag === 'inner' || expression === 'thinking') return { tone: 'thought', mixed: false };
    const unwrapped = unwrapPairedQuotes(text);
    if (THOUGHT_STAGE_RE.test(text) || THOUGHT_PREFIX_RE.test(unwrapped)) return { tone: 'thought', mixed: false };
    if (tag === 'whisper' || tag === 'aside' || tag === 'mutter') return { tone: 'whisper', mixed: false };
    if (WHISPER_STAGE_RE.test(text) || WHISPER_PREFIX_RE.test(unwrapped) || isWholeParenthetical(text)) {
        return { tone: 'whisper', mixed: false };
    }
    const closing = extractClosingPunctuation(text);
    const hasQ = /[?？؟]/.test(closing);
    const hasE = /[!！]/.test(closing);
    if (hasQ && hasE) return { tone: 'question', mixed: true };
    if (hasQ) return { tone: 'question', mixed: false };
    if (hasE) return { tone: 'exclaim', mixed: false };
    return normal;
}

export function classifyBubbleTone(beatOrText, options = {}) {
    return classifyBubbleToneDetail(beatOrText, options).tone;
}
