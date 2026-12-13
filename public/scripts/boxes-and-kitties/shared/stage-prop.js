// Shared safe stage-object schema constants and plain-text helpers (plan §2.4).
// Pure and dependency-free: imported by both server sanitisation and browser rendering.

export const STAGE_PROP_SCHEMA = 'bk.prop/1';

export const STAGE_PROP_KINDS = Object.freeze(['poster', 'letter', 'flyer', 'terminal', 'clue']);
export const STAGE_PROP_SKINS = Object.freeze(['paper', 'ink', 'signal']);
export const STAGE_PROP_ANCHORS = Object.freeze(['stage', 'side', 'overlay']);
export const STAGE_PROP_TAGS = Object.freeze(['p', 'strong', 'em', 'code', 'br']);
export const STAGE_PROP_BLOCK_TAGS = Object.freeze(['p', 'strong', 'em', 'code']);

export const STAGE_PROP_LIMITS = Object.freeze({
    titleMin: 1,
    titleMax: 64,
    blocksMin: 1,
    blocksMax: 4,
    blockChars: 160,
    maxBytes: 1536,
    maxDepth: 3,
    maxNodes: 24,
});

export const STAGE_PROP_INSPECT_LABELS = Object.freeze({
    poster: 'Inspect poster',
    letter: 'Inspect letter',
    flyer: 'Inspect flyer',
    terminal: 'Inspect terminal',
    clue: 'Inspect clue',
});

export const STAGE_PROP_KIND_LABELS = Object.freeze({
    poster: 'Poster',
    letter: 'Letter',
    flyer: 'Flyer',
    terminal: 'Terminal',
    clue: 'Clue',
});

const PROP_ID_RE = /^[a-z0-9][a-z0-9_-]{1,47}$/;

export function isStagePropId(value) {
    return typeof value === 'string' && PROP_ID_RE.test(value);
}

export function inspectLabelForProp(prop) {
    const kind = typeof prop?.kind === 'string' ? prop.kind : '';
    return Object.hasOwn(STAGE_PROP_INSPECT_LABELS, kind)
        ? STAGE_PROP_INSPECT_LABELS[kind]
        : 'Inspect object';
}

export function kindLabelForProp(prop) {
    const kind = typeof prop?.kind === 'string' ? prop.kind : '';
    return Object.hasOwn(STAGE_PROP_KIND_LABELS, kind)
        ? STAGE_PROP_KIND_LABELS[kind]
        : 'Object';
}

export function stripStagePropMarkup(value) {
    return String(value ?? '')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/?(?:p|strong|em|code)>/gi, '')
        .replace(/<[^>]*>/g, '')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;|&apos;/g, '\'')
        .replace(/&amp;/g, '&')
        .replace(/[ \t]+/g, ' ')
        .trim();
}

export function stagePropPlainLines(prop) {
    if (!prop || typeof prop !== 'object') return [];
    const blocks = Array.isArray(prop.blocks) ? prop.blocks : [];
    const out = [];
    for (const block of blocks) {
        const text = stripStagePropMarkup(block?.text ?? '');
        if (text) out.push(text);
    }
    return out;
}

export function stagePropPlainText(prop) {
    if (!prop || typeof prop !== 'object') return '';
    const title = stripStagePropMarkup(prop.title ?? '');
    const lines = stagePropPlainLines(prop);
    if (!title && !lines.length) return '';
    const prefix = `[${kindLabelForProp(prop)}: ${title}]`;
    return lines.length ? `${prefix}\n${lines.join('\n')}` : prefix;
}

export function utf8ByteLength(text) {
    if (typeof TextEncoder !== 'undefined') {
        return new TextEncoder().encode(String(text ?? '')).length;
    }
    return String(text ?? '').length;
}
