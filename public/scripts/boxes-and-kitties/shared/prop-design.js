// Styled stage-object recipe (bk.prop design v1): validation and text escaping; pure.

export const PROP_DESIGN_LIMITS = Object.freeze({ maxBytes: 1024, maxMarks: 3 });
export const PROP_DESIGN_FORMS = Object.freeze(['receipt', 'docket', 'letter', 'dial', 'terminal', 'scroll', 'clipping', 'map', 'dossier']);
export const PROP_DESIGN_PALETTES = Object.freeze(['parchment', 'ink', 'neon', 'slate', 'rose', 'moss']);
export const PROP_DESIGN_TYPES = Object.freeze(['serif', 'sans', 'mono', 'hand']);
export const PROP_DESIGN_MARKS = Object.freeze(['ink-stain', 'seal', 'stamp', 'fold', 'tape', 'redaction', 'grid']);
export const PROP_DESIGN_INTERACTIONS = Object.freeze(['none', 'flip', 'tabs', 'reveal', 'dial']);
export const PROP_DESIGN_CSP = 'default-src \'none\'; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'; img-src data:; connect-src \'none\'; font-src \'none\'; media-src \'none\'; object-src \'none\'; frame-src \'none\'; worker-src \'none\'; base-uri \'none\'; form-action \'none\'';

const KEYS = new Set(['v', 'form', 'palette', 'type', 'marks', 'interaction', 'front', 'back']);

function byteLength(text) {
    return typeof TextEncoder === 'undefined' ? text.length : new TextEncoder().encode(text).length;
}

function pick(value, list, fallback) {
    if (value === undefined) return fallback;
    return list.includes(value) ? value : null;
}

function indices(value, count, used) {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > count) return null;
    const out = [];
    for (const index of value) {
        if (!Number.isInteger(index) || index < 0 || index >= count || used.has(index)) return null;
        used.add(index);
        out.push(index);
    }
    return out;
}

/** Normalises a closed design recipe for a prop with `blockCount` blocks; null when anything is off. */
export function validatePropDesign(raw, blockCount) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const count = Number.isInteger(blockCount) ? blockCount : 0;
    if (count < 1) return null;
    let text;
    try { text = JSON.stringify(raw); } catch { return null; }
    if (byteLength(text) > PROP_DESIGN_LIMITS.maxBytes) return null;
    if (Object.keys(raw).some(key => !KEYS.has(key)) || raw.v !== 1) return null;
    const form = pick(raw.form, PROP_DESIGN_FORMS, null);
    const palette = pick(raw.palette, PROP_DESIGN_PALETTES, 'parchment');
    const type = pick(raw.type, PROP_DESIGN_TYPES, 'serif');
    let interaction = pick(raw.interaction, PROP_DESIGN_INTERACTIONS, 'none');
    if (!form || !palette || !type || !interaction) return null;
    const marks = raw.marks === undefined ? [] : raw.marks;
    if (!Array.isArray(marks) || marks.length > PROP_DESIGN_LIMITS.maxMarks) return null;
    if (marks.some(mark => !PROP_DESIGN_MARKS.includes(mark)) || new Set(marks).size !== marks.length) return null;
    const used = new Set();
    const front = indices(raw.front, count, used);
    const back = indices(raw.back, count, used);
    if (!front || !back) return null;
    for (let i = 0; i < count; i += 1) if (!used.has(i)) front.push(i);
    if (interaction === 'flip' || interaction === 'reveal') {
        if (!back.length && front.length > 1) back.push(front.pop());
        if (!back.length) interaction = 'none';
    }
    if ((interaction === 'tabs' || interaction === 'dial') && count < 2) interaction = 'none';
    if (interaction !== 'flip' && interaction !== 'reveal') {
        front.push(...back.splice(0));
    }
    return { v: 1, form, palette, type, marks: [...marks], interaction, front, back };
}

export function escapePropHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export function decodePropText(text) {
    return text
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;|&apos;/g, '\'')
        .replace(/&amp;/g, '&');
}

/** Re-renders a stored block fragment keeping only bare strong/em/code/br tags; everything else is text. */
export function propBlockHtml(fragment) {
    const parts = String(fragment ?? '').split(/(<\/?(?:strong|em|code)>|<br\s*\/?>)/i);
    let html = '';
    const open = [];
    for (const [index, part] of parts.entries()) {
        const tag = index % 2 ? part.match(/^<(\/?)(strong|em|code|br)\b/i) : null;
        if (!tag) {
            html += escapePropHtml(decodePropText(part.replace(/<[^>]*>/g, '')));
            continue;
        }
        const name = tag[2].toLowerCase();
        if (name === 'br') {
            html += '<br>';
        } else if (!tag[1]) {
            open.push(name);
            html += `<${name}>`;
        } else if (open.at(-1) === name) {
            open.pop();
            html += `</${name}>`;
        }
    }
    while (open.length) html += `</${open.pop()}>`;
    return html;
}
