/**
 * Paper stocks and typography for the Story Studio. Pure data and builders:
 * nothing here touches the DOM or the host. studio.js injects the sheet that
 * paperCss() returns once per page and sets body[data-sbstory-paper] to the
 * resolved stock, so every colour in the studio reads from one place.
 *
 * Every palette is contrast-checked by tests/story-studio-foundation.test.js:
 * ink on sheet, desk, chrome, raised, highlight and tint, and muted ink on
 * sheet, chrome and raised, all reach 4.5:1; borders reach 3:1 against the sheet.
 */

export const PAPER_TONES = Object.freeze(['light', 'dark']);

/**
 * Paper stocks. Each paints the desk (behind everything), the sheet (the
 * manuscript), the chrome (bars and panes) and raised surfaces (cards and
 * popover), with `ink`, `muted`, `border`, `highlight` (codex matches),
 * `tint` (the shade on AI continuations), `accent` and `onAccent`.
 */
export const PAPERS = Object.freeze({
    parchment: {
        id: 'parchment', name: 'Warm Parchment', tone: 'light',
        desk: '#d9c9a5', sheet: '#f6eedc', chrome: '#efe1c0', raised: '#fbf4e3',
        ink: '#2b2118', muted: '#66594a', border: '#8f7a4e', highlight: '#efd9a8', tint: '#e3d2b0',
        accent: '#8a5a2b', onAccent: '#fff8ec',
    },
    vellum: {
        id: 'vellum', name: 'Cream Vellum', tone: 'light',
        desk: '#e3dccb', sheet: '#fbf6e9', chrome: '#f1ead8', raised: '#fffdf4',
        ink: '#2f2a22', muted: '#6b6355', border: '#8c8062', highlight: '#e9dfc0', tint: '#ece3cf',
        accent: '#6b6a3f', onAccent: '#fdfcf4',
    },
    cotton: {
        id: 'cotton', name: 'Crisp Cotton', tone: 'light',
        desk: '#dfe3e6', sheet: '#fbfcfd', chrome: '#eef1f3', raised: '#ffffff',
        ink: '#1f2429', muted: '#5b646c', border: '#7a8791', highlight: '#dce8f0', tint: '#e6edf2',
        accent: '#2f6f8f', onAccent: '#f7fbfd',
    },
    linen: {
        id: 'linen', name: 'Laid Linen', tone: 'light',
        desk: '#d6d3c9', sheet: '#f3f1e8', chrome: '#e8e5da', raised: '#faf9f3',
        ink: '#26262a', muted: '#61605f', border: '#827e6d', highlight: '#e2ddc9', tint: '#e7e4d8',
        accent: '#55664e', onAccent: '#f8f9f5',
    },
    sage: {
        id: 'sage', name: 'Sage Bond', tone: 'light',
        desk: '#c9d2c0', sheet: '#eef2e6', chrome: '#e1e8d7', raised: '#f8faf3',
        ink: '#1f2a20', muted: '#55634f', border: '#728568', highlight: '#d3e0c4', tint: '#dde6d2',
        accent: '#3f6b4a', onAccent: '#f6faf5',
    },
    midnight: {
        id: 'midnight', name: 'Fountain Midnight', tone: 'dark',
        desk: '#0b1020', sheet: '#1a1f29', chrome: '#0f1529', raised: '#1c2542',
        ink: '#e6e8f2', muted: '#a4abc6', border: '#64719b', highlight: '#1d2a4d', tint: '#182243',
        accent: '#9db9ff', onAccent: '#0b1020',
    },
    espresso: {
        id: 'espresso', name: 'Espresso Rag', tone: 'dark',
        desk: '#17100c', sheet: '#241a14', chrome: '#1c140f', raised: '#2f2219',
        ink: '#f1e6d8', muted: '#b9a893', border: '#8a7360', highlight: '#33251b', tint: '#2a1e16',
        accent: '#e0a86c', onAccent: '#1c140f',
    },
    'sepia-dusk': {
        id: 'sepia-dusk', name: 'Warm Sepia Dusk', tone: 'dark',
        desk: '#1a1410', sheet: '#261e17', chrome: '#201812', raised: '#32271d',
        ink: '#efe0c8', muted: '#b6a48a', border: '#8e765b', highlight: '#362a1f', tint: '#2d231a',
        accent: '#e8b088', onAccent: '#201812',
    },
    charcoal: {
        id: 'charcoal', name: 'Charcoal Vellum', tone: 'dark',
        desk: '#0e0e10', sheet: '#17171a', chrome: '#121214', raised: '#202024',
        ink: '#e8e8ea', muted: '#a9a9b0', border: '#6e6e78', highlight: '#232329', tint: '#1c1c20',
        accent: '#a8b8ff', onAccent: '#0e0e10',
    },
    'forest-ink': {
        id: 'forest-ink', name: 'Forest Ink', tone: 'dark',
        desk: '#0a120e', sheet: '#111c16', chrome: '#0d1611', raised: '#182620',
        ink: '#dfeae2', muted: '#a0b3a5', border: '#5f7f6b', highlight: '#16281f', tint: '#132019',
        accent: '#8fd6ab', onAccent: '#0a120e',
    },
});

/**
 * The page's fonts. Nunito is bundled with the app; the others use what the device has.
 * 'Clean sans' used to be the default under the id 'clean-sans', and every settings save wrote
 * that default out. A saved 'clean-sans' is therefore no choice: it is unknown here and follows
 * the default, while picking Clean sans now saves 'plain-sans'.
 */
export const FONT_STACKS = Object.freeze({
    nunito: { id: 'nunito', name: 'Nunito', stack: '"Nunito", "Figtree", system-ui, "Segoe UI", "Noto Sans", sans-serif' },
    'book-serif': { id: 'book-serif', name: 'Book serif', stack: '"Iowan Old Style", "Palatino Linotype", Palatino, "Book Antiqua", "Noto Serif", Georgia, "Liberation Serif", serif' },
    'editorial-serif': { id: 'editorial-serif', name: 'Editorial serif', stack: '"Source Serif 4", "Source Serif Pro", "Literata", "PT Serif", "Libre Baskerville", "Times New Roman", "Liberation Serif", serif' },
    'plain-sans': { id: 'plain-sans', name: 'Clean sans', stack: '"Inter", "Segoe UI", "Helvetica Neue", "Noto Sans", Arial, sans-serif' },
    'typewriter-mono': { id: 'typewriter-mono', name: 'Typewriter mono', stack: '"JetBrains Mono", "IBM Plex Mono", "Courier New", "Noto Sans Mono", monospace' },
});

/** Measure in characters: paperback, trade and wide. */
export const PAGE_WIDTHS = Object.freeze({
    paperback: { id: 'paperback', name: 'Paperback', measure: '60ch' },
    trade: { id: 'trade', name: 'Trade', measure: '70ch' },
    wide: { id: 'wide', name: 'Wide', measure: '84ch' },
});

export const LINE_HEIGHTS = Object.freeze({
    compact: { id: 'compact', name: 'Compact', value: '1.55' },
    book: { id: 'book', name: 'Book', value: '1.75' },
    airy: { id: 'airy', name: 'Airy', value: '1.95' },
});

/** `indent` opens each paragraph with a text indent and no gap; `block` separates paragraphs with a gap. */
export const PARAGRAPH_STYLES = Object.freeze({
    indent: { id: 'indent', name: 'Book indent' },
    block: { id: 'block', name: 'Block' },
});

export const DEFAULT_PAPER_SETTINGS = Object.freeze({
    paper: 'auto',
    lightPaper: 'parchment',
    darkPaper: 'midnight',
    grain: true,
    font: 'nunito',
    width: 'trade',
    lineHeight: 'book',
    paragraph: 'block',
});

function oneOf(value, table, fallback) {
    return Object.hasOwn(table, value) ? value : fallback;
}

/** Fills defaults and drops unknown values; never throws on odd saved settings. */
export function normalizePaperSettings(raw) {
    const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    // The old single 'Serif font' switch maps onto the font list so it keeps working.
    const legacyFont = source.serif === true ? 'book-serif' : DEFAULT_PAPER_SETTINGS.font;
    return {
        paper: source.paper === 'auto' ? 'auto' : oneOf(source.paper, PAPERS, DEFAULT_PAPER_SETTINGS.paper),
        lightPaper: oneOf(source.lightPaper, PAPERS, DEFAULT_PAPER_SETTINGS.lightPaper),
        darkPaper: oneOf(source.darkPaper, PAPERS, DEFAULT_PAPER_SETTINGS.darkPaper),
        grain: source.grain !== false,
        font: oneOf(source.font, FONT_STACKS, legacyFont),
        width: oneOf(source.width, PAGE_WIDTHS, DEFAULT_PAPER_SETTINGS.width),
        lineHeight: oneOf(source.lineHeight, LINE_HEIGHTS, DEFAULT_PAPER_SETTINGS.lineHeight),
        paragraph: oneOf(source.paragraph, PARAGRAPH_STYLES, DEFAULT_PAPER_SETTINGS.paragraph),
    };
}

/** A stock chosen for a tone falls back to the default of that tone when it is the wrong tone or unknown. */
export function stockForTone(id, tone) {
    const paper = Object.hasOwn(PAPERS, id) ? PAPERS[id] : null;
    if (paper && paper.tone === tone) {
        return paper;
    }
    return PAPERS[tone === 'dark' ? DEFAULT_PAPER_SETTINGS.darkPaper : DEFAULT_PAPER_SETTINGS.lightPaper];
}

/**
 * Which stock to show. A chat may lock its own stock (`override`), the account may
 * lock one (`settings.paper`), and `auto` follows the surface tone.
 */
export function resolvePaper({ settings, override = null, tone = 'light' } = {}) {
    const paper = normalizePaperSettings(settings);
    const locked = Object.hasOwn(PAPERS, override) ? PAPERS[override] : null;
    if (locked) {
        return { ...locked, mode: 'chat' };
    }
    if (paper.paper !== 'auto') {
        return { ...PAPERS[paper.paper], mode: 'locked' };
    }
    return { ...stockForTone(tone === 'dark' ? paper.darkPaper : paper.lightPaper, tone), mode: 'auto' };
}

/**
 * What picking a stock in the popover changes, as a settings patch. With one
 * stock locked for the account the pick replaces it. With Auto the pick
 * becomes the light or the dark half of the pair (the stock's own tone) and
 * Auto keeps following the app. An unknown stock changes nothing.
 */
export function pickPaper(settings, stockId) {
    const stock = Object.hasOwn(PAPERS, stockId) ? PAPERS[stockId] : null;
    if (!stock) return {};
    if (normalizePaperSettings(settings).paper !== 'auto') return { paper: stockId };
    return { [stock.tone === 'dark' ? 'darkPaper' : 'lightPaper']: stockId };
}

function hexToRgb(hex) {
    const value = String(hex).replace('#', '');
    const full = value.length === 3 ? value.split('').map((c) => c + c).join('') : value;
    const number = Number.parseInt(full, 16);
    return [(number >> 16) & 255, (number >> 8) & 255, number & 255];
}

/** WCAG relative luminance. */
export function luminance(hex) {
    const [r, g, b] = hexToRgb(hex).map((channel) => {
        const s = channel / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio between two hex colours, from 1 to 21. */
export function contrast(a, b) {
    const first = luminance(a);
    const second = luminance(b);
    const [high, low] = first >= second ? [first, second] : [second, first];
    return (high + 0.05) / (low + 0.05);
}

function rule(selector, declarations) {
    return `${selector} { ${Object.entries(declarations).map(([property, value]) => `${property}: ${value};`).join(' ')} }`;
}

function paperVariables(paper) {
    return {
        '--sbst-desk': paper.desk,
        '--sbst-sheet': paper.sheet,
        '--sbst-chrome': paper.chrome,
        '--sbst-raised': paper.raised,
        '--sbst-ink': paper.ink,
        '--sbst-muted': paper.muted,
        '--sbst-border': paper.border,
        '--sbst-highlight': paper.highlight,
        '--sbst-tint': paper.tint,
        '--sbst-accent': paper.accent,
        '--sbst-on-accent': paper.onAccent,
    };
}

/**
 * The whole paper and typography sheet as one string. Each stock is one rule keyed
 * on body[data-sbstory-paper], so switching stock repaints the studio without
 * rebuilding any node.
 */
export function paperCss() {
    const rules = [];
    for (const paper of Object.values(PAPERS)) {
        rules.push(rule(`body.sbstory[data-sbstory-paper='${paper.id}']`, paperVariables(paper)));
    }
    for (const font of Object.values(FONT_STACKS)) {
        rules.push(rule(`body.sbstory[data-sbstory-font='${font.id}']`, { '--sbst-font': font.stack }));
    }
    for (const width of Object.values(PAGE_WIDTHS)) {
        rules.push(rule(`body.sbstory[data-sbstory-width='${width.id}']`, { '--sbst-measure': width.measure }));
    }
    for (const height of Object.values(LINE_HEIGHTS)) {
        rules.push(rule(`body.sbstory[data-sbstory-leading='${height.id}']`, { '--sbst-leading': height.value }));
    }
    rules.push(rule('body.sbstory[data-sbstory-grain=\'off\']', { '--sbst-grain': 'none' }));
    rules.push(rule('body.sbstory[data-sbstory-grain=\'on\']', {
        '--sbst-grain': 'url(\'/img/neconyan/paper-fibre.webp\')',
    }));
    return rules.join('\n');
}
