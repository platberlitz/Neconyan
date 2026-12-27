// Stage-object schema shared by server and browser; pure.

export const STAGE_PROP_SCHEMA = 'bk.prop/1';

export const STAGE_PROP_TAGS = Object.freeze(['p', 'strong', 'em', 'code', 'br']);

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
