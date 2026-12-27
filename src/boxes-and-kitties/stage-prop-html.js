// Strict zero-dependency server positive HTML tokeniser/AST gate and closed
// bk.prop/1 parser/validator for Boxes & Kitties stage objects (plan §2.4).

import crypto from 'node:crypto';
import {
    STAGE_PROP_LIMITS,
    STAGE_PROP_SCHEMA,
    STAGE_PROP_TAGS,
    kindLabelForProp,
    stagePropPlainLines,
    stripStagePropMarkup,
} from '../../public/scripts/boxes-and-kitties/shared/stage-prop.js';
import { validatePropDesign } from '../../public/scripts/boxes-and-kitties/shared/prop-design.js';
import { DESIGN_LINE_RE, parsePropDesignLine } from './prop-design.js';

const STAGE_PROP_KINDS = Object.freeze(['poster', 'letter', 'flyer', 'terminal', 'clue']);
const STAGE_PROP_SKINS = Object.freeze(['paper', 'ink', 'signal']);
const STAGE_PROP_ANCHORS = Object.freeze(['stage', 'side', 'overlay']);
const STAGE_PROP_BLOCK_TAGS = Object.freeze(['p', 'strong', 'em', 'code']);
const PROP_ID_RE = /^[a-z0-9][a-z0-9_-]{1,47}$/;
const KIND_SET = new Set(STAGE_PROP_KINDS);
const SKIN_SET = new Set(STAGE_PROP_SKINS);
const ANCHOR_SET = new Set(STAGE_PROP_ANCHORS);
const TAG_SET = new Set(STAGE_PROP_TAGS);
const BLOCK_TAG_SET = new Set(STAGE_PROP_BLOCK_TAGS);
const ALLOWED_PROP_KEYS = new Set(['schema', 'id', 'kind', 'skin', 'title', 'blocks', 'anchor', 'sourceId', 'design']);
const ALLOWED_BLOCK_KEYS = new Set(['tag', 'text']);

const MACRO_RE = /\{\{|\}\}/;
const UNSAFE_SCHEME_RE = /(?:javascript|vbscript|data)\s*:|https?:\/\/|\/\/[^\s]|url\s*\(|@import\b|expression\s*\(/i;
const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const PROP_LINE_RE = /^\s*@prop\b(.*)$/i;
const PROP_HEADER_RE = /^\s*([a-z]+)\s+([a-z]+)\s*:\s*(.+)$/i;
const BLOCK_PREFIX_RE = /^(p|strong|em|code)\s*:\s*(.+)$/i;
const OPEN_TAG_RE = /^<([a-z]+)(\s*\/)?\s*>$/i;
const CLOSE_TAG_RE = /^<\/([a-z]+)\s*>$/i;
const ENTITY_RE = /&(?:amp|lt|gt|quot|apos|#39);/g;

function isStagePropId(value) {
    return typeof value === 'string' && PROP_ID_RE.test(value);
}

function stagePropPlainText(prop) {
    if (!prop || typeof prop !== 'object') return '';
    const title = stripStagePropMarkup(prop.title ?? '');
    const lines = stagePropPlainLines(prop);
    if (!title && !lines.length) return '';
    const prefix = `[${kindLabelForProp(prop)}: ${title}]`;
    return lines.length ? `${prefix}\n${lines.join('\n')}` : prefix;
}

function decodeSafeEntities(text) {
    return String(text ?? '').replace(ENTITY_RE, entity => {
        switch (entity) {
            case '&amp;': return '&';
            case '&lt;': return '<';
            case '&gt;': return '>';
            case '&quot;': return '"';
            case '&apos;':
            case '&#39;': return '\'';
            default: return entity;
        }
    });
}

function escapeHtmlText(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function hasForbiddenTokens(raw) {
    if (typeof raw !== 'string') return 'bad_type';
    if (CONTROL_RE.test(raw)) return 'control_chars';
    if (MACRO_RE.test(raw)) return 'macro_forbidden';
    if (UNSAFE_SCHEME_RE.test(raw)) return 'unsafe_url_or_css';
    if (/<!--|<!\[|<\?/.test(raw)) return 'comment_or_pi';
    return null;
}

/**
 * Pure zero-dependency positive HTML tokeniser and AST gate.
 * Allows ONLY zero-attribute p, strong, em, code, and br within depth <= 3
 * and node count <= 24. Fails closed on any unknown tag, attribute, CSS, URL,
 * script, macro, or mismatched tag.
 *
 * @param {string} input
 * @param {{maxDepth?: number, maxNodes?: number, maxChars?: number}} [options]
 * @returns {{ok: boolean, html?: string, text?: string, nodes?: number, reason?: string}}
 */
export function sanitiseStagePropFragment(input, {
    maxDepth = STAGE_PROP_LIMITS.maxDepth,
    maxNodes = STAGE_PROP_LIMITS.maxNodes,
    maxChars = STAGE_PROP_LIMITS.blockChars,
} = {}) {
    if (typeof input !== 'string') return { ok: false, reason: 'bad_type' };
    const trimmed = input.replace(/\r\n?/g, ' ').replace(/\n+/g, ' ').trim();
    if (!trimmed) return { ok: false, reason: 'empty' };
    if (trimmed.length > maxChars) return { ok: false, reason: 'too_long' };
    const forbidden = hasForbiddenTokens(trimmed);
    if (forbidden) return { ok: false, reason: forbidden };

    const root = { tag: null, children: [] };
    const stack = [root];
    let nodes = 0;
    let cursor = 0;

    while (cursor < trimmed.length) {
        const nextLt = trimmed.indexOf('<', cursor);
        if (nextLt === -1) {
            const chunk = trimmed.slice(cursor);
            if (chunk.includes('>')) return { ok: false, reason: 'stray_gt' };
            const decoded = decodeSafeEntities(chunk);
            if (hasForbiddenTokens(decoded)) return { ok: false, reason: 'encoded_forbidden' };
            nodes += 1;
            if (nodes > maxNodes) return { ok: false, reason: 'too_many_nodes' };
            stack[stack.length - 1].children.push({ type: 'text', value: decoded });
            break;
        }
        if (nextLt > cursor) {
            const chunk = trimmed.slice(cursor, nextLt);
            if (chunk.includes('>')) return { ok: false, reason: 'stray_gt' };
            const decoded = decodeSafeEntities(chunk);
            if (hasForbiddenTokens(decoded)) return { ok: false, reason: 'encoded_forbidden' };
            nodes += 1;
            if (nodes > maxNodes) return { ok: false, reason: 'too_many_nodes' };
            stack[stack.length - 1].children.push({ type: 'text', value: decoded });
        }
        const closeGt = trimmed.indexOf('>', nextLt + 1);
        if (closeGt === -1) return { ok: false, reason: 'unclosed_tag' };
        const rawTag = trimmed.slice(nextLt, closeGt + 1);
        // Reject nested '<' inside a tag token.
        if (rawTag.indexOf('<', 1) !== -1) return { ok: false, reason: 'nested_lt' };

        const closeMatch = rawTag.match(CLOSE_TAG_RE);
        if (closeMatch) {
            const tag = closeMatch[1].toLowerCase();
            if (!TAG_SET.has(tag) || tag === 'br') return { ok: false, reason: 'disallowed_close_tag' };
            const top = stack[stack.length - 1];
            if (stack.length <= 1 || top.tag !== tag) return { ok: false, reason: 'mismatched_tag' };
            stack.pop();
            cursor = closeGt + 1;
            continue;
        }

        const openMatch = rawTag.match(OPEN_TAG_RE);
        if (!openMatch) return { ok: false, reason: 'disallowed_or_attributed_tag' };
        const tag = openMatch[1].toLowerCase();
        const selfClose = Boolean(openMatch[2]);
        if (!TAG_SET.has(tag)) return { ok: false, reason: 'disallowed_tag' };
        if (tag !== 'br' && selfClose) return { ok: false, reason: 'self_close_non_void' };

        const nextDepth = stack.length; // root is depth 0; first child is depth 1
        if (nextDepth > maxDepth) return { ok: false, reason: 'too_deep' };
        nodes += 1;
        if (nodes > maxNodes) return { ok: false, reason: 'too_many_nodes' };

        const el = { type: 'element', tag, children: [] };
        stack[stack.length - 1].children.push(el);
        if (tag !== 'br') stack.push(el);
        cursor = closeGt + 1;
    }

    if (stack.length !== 1) return { ok: false, reason: 'unclosed_element' };

    const htmlParts = [];
    const textParts = [];
    const renderNode = node => {
        if (node.type === 'text') {
            htmlParts.push(escapeHtmlText(node.value));
            textParts.push(node.value);
            return;
        }
        if (node.tag === 'br') {
            htmlParts.push('<br>');
            textParts.push('\n');
            return;
        }
        htmlParts.push(`<${node.tag}>`);
        for (const child of node.children) renderNode(child);
        htmlParts.push(`</${node.tag}>`);
    };
    for (const child of root.children) renderNode(child);

    const html = htmlParts.join('').trim();
    const text = textParts.join('').replace(/[ \t]+/g, ' ').trim();
    if (!text) return { ok: false, reason: 'empty_text' };
    if (html.length > maxChars * 2) return { ok: false, reason: 'serialised_too_long' };
    if (hasForbiddenTokens(text)) return { ok: false, reason: 'decoded_forbidden' };
    return { ok: true, html, text, nodes };
}

function sanitiseTitle(rawTitle) {
    if (typeof rawTitle !== 'string') return { ok: false, reason: 'bad_title' };
    const cleaned = rawTitle.replace(/\r\n?/g, ' ').replace(/\s+/g, ' ').trim();
    if (cleaned.length < STAGE_PROP_LIMITS.titleMin || cleaned.length > STAGE_PROP_LIMITS.titleMax) {
        return { ok: false, reason: 'title_length' };
    }
    if (/[<>]/.test(cleaned)) return { ok: false, reason: 'title_markup' };
    const forbidden = hasForbiddenTokens(cleaned);
    if (forbidden) return { ok: false, reason: forbidden };
    return { ok: true, title: cleaned };
}

function stablePropId(prefix, kind, skin, title, blocks) {
    const safePrefix = String(prefix ?? 'prop').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 16) || 'prop';
    const digest = crypto.createHash('sha256')
        .update(`${kind}|${skin}|${title}|${JSON.stringify(blocks)}`)
        .digest('hex')
        .slice(0, 12);
    return `${safePrefix}-${digest}`;
}

/**
 * Validates and normalises a closed bk.prop/1 object.
 * Returns null if any key, tag, limit, or sanitisation check fails.
 */
export function validateStageProp(raw, { idPrefix = 'prop', defaultAnchor = 'stage' } = {}) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    for (const key of Object.keys(raw)) {
        if (!ALLOWED_PROP_KEYS.has(key)) return null;
    }
    if (raw.schema !== STAGE_PROP_SCHEMA) return null;
    if (!KIND_SET.has(raw.kind)) return null;
    if (!SKIN_SET.has(raw.skin)) return null;
    const anchor = raw.anchor === undefined ? defaultAnchor : raw.anchor;
    if (!ANCHOR_SET.has(anchor)) return null;

    const titleCheck = sanitiseTitle(raw.title);
    if (!titleCheck.ok) return null;

    if (!Array.isArray(raw.blocks)) return null;
    if (raw.blocks.length < STAGE_PROP_LIMITS.blocksMin || raw.blocks.length > STAGE_PROP_LIMITS.blocksMax) {
        return null;
    }

    const blocks = [];
    for (const entry of raw.blocks) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
        for (const key of Object.keys(entry)) {
            if (!ALLOWED_BLOCK_KEYS.has(key)) return null;
        }
        const tag = typeof entry.tag === 'string' ? entry.tag.toLowerCase() : '';
        if (!BLOCK_TAG_SET.has(tag)) return null;
        const checked = sanitiseStagePropFragment(entry.text, {
            maxDepth: STAGE_PROP_LIMITS.maxDepth,
            maxNodes: STAGE_PROP_LIMITS.maxNodes,
            maxChars: STAGE_PROP_LIMITS.blockChars,
        });
        if (!checked.ok) return null;
        blocks.push({ tag, text: checked.html });
    }

    let sourceId;
    if (raw.sourceId !== undefined) {
        if (!isStagePropId(raw.sourceId)) return null;
        sourceId = raw.sourceId;
    }

    const id = isStagePropId(raw.id)
        ? raw.id
        : stablePropId(idPrefix, raw.kind, raw.skin, titleCheck.title, blocks);

    const out = {
        schema: STAGE_PROP_SCHEMA,
        id,
        kind: raw.kind,
        skin: raw.skin,
        title: titleCheck.title,
        blocks,
        anchor,
        ...(sourceId ? { sourceId } : {}),
    };
    if (Buffer.byteLength(JSON.stringify(out), 'utf8') > STAGE_PROP_LIMITS.maxBytes) {
        return null;
    }
    const design = raw.design === undefined ? null : validatePropDesign(raw.design, blocks.length);
    if (design) out.design = design;
    return out;
}

export function publicStageProp(raw) {
    return validateStageProp(raw);
}

/**
 * Ties a clue to the found lead it names (plan 5.9): a prop whose title or
 * text names a found lead's title, item or object carries that lead's id as
 * sourceId, open leads first. The prop holds only the id.
 */
export function linkPropToLead(prop, state) {
    if (!prop || prop.sourceId) return prop;
    const said = decodeSafeEntities([prop.title, ...(prop.blocks ?? []).map(block => block.text)].join(' ').replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').toLowerCase();
    const found = Object.entries(state?.adventure?.puzzles ?? {})
        .filter(([id, entry]) => entry?.def && entry.status !== 'hidden' && isStagePropId(id))
        .sort(([, a], [, b]) => Number(a.status === 'solved') - Number(b.status === 'solved'));
    for (const [id, { def }] of found) {
        const names = [def.title, ...(def.items ?? []).map(item => item?.name), ...(def.objects ?? []).map(object => object?.name)];
        if (names.some(name => typeof name === 'string' && name.length >= 4 && said.includes(name.toLowerCase()))) return { ...prop, sourceId: id };
    }
    return prop;
}

/**
 * Parses one single-line `@prop <kind> <skin>: <title> | <block1> [| <block2> ...]`
 * directive into a validated closed bk.prop/1 object, or null when malformed.
 */
export function parseStagePropLine(rawLine, { idPrefix = 'prop', anchor = 'stage', sourceId = null } = {}) {
    if (typeof rawLine !== 'string') return { ok: false, prop: null, reason: 'bad_type' };
    if (Buffer.byteLength(rawLine, 'utf8') > STAGE_PROP_LIMITS.maxBytes) {
        return { ok: false, prop: null, reason: 'too_large' };
    }
    const lineMatch = rawLine.match(PROP_LINE_RE);
    if (!lineMatch) return { ok: false, prop: null, reason: 'not_prop' };
    const rest = lineMatch[1] ?? '';
    const headMatch = rest.match(PROP_HEADER_RE);
    if (!headMatch) return { ok: false, prop: null, reason: 'bad_header' };

    const kind = headMatch[1].toLowerCase();
    const skin = headMatch[2].toLowerCase();
    if (!KIND_SET.has(kind)) return { ok: false, prop: null, reason: 'bad_kind' };
    if (!SKIN_SET.has(skin)) return { ok: false, prop: null, reason: 'bad_skin' };

    const segments = headMatch[3].split('|').map(part => part.trim()).filter(Boolean);
    if (segments.length < 2 || segments.length > STAGE_PROP_LIMITS.blocksMax + 1) {
        return { ok: false, prop: null, reason: 'bad_segments' };
    }

    const titleRaw = segments[0];
    const blockSegments = segments.slice(1);
    const blocks = [];
    for (const seg of blockSegments) {
        let tag = 'p';
        let text = seg;
        const prefix = seg.match(BLOCK_PREFIX_RE);
        if (prefix && BLOCK_TAG_SET.has(prefix[1].toLowerCase())) {
            tag = prefix[1].toLowerCase();
            text = prefix[2].trim();
        }
        const checked = sanitiseStagePropFragment(text, {
            maxDepth: STAGE_PROP_LIMITS.maxDepth,
            maxNodes: STAGE_PROP_LIMITS.maxNodes,
            maxChars: STAGE_PROP_LIMITS.blockChars,
        });
        if (!checked.ok) {
            return { ok: false, prop: null, reason: `block:${checked.reason}` };
        }
        blocks.push({ tag, text: checked.html });
    }

    const prop = validateStageProp({
        schema: STAGE_PROP_SCHEMA,
        id: stablePropId(idPrefix, kind, skin, titleRaw, blocks),
        kind,
        skin,
        title: titleRaw,
        blocks,
        anchor,
        ...(sourceId ? { sourceId } : {}),
    }, { idPrefix, defaultAnchor: anchor });

    if (!prop) return { ok: false, prop: null, reason: 'validation_failed' };
    return { ok: true, prop, reason: null };
}

/**
 * Extracts and removes any `@prop` lines from raw narration BEFORE narration
 * parsing or prose editors run. Only a valid trailing `@prop` line produces a
 * stage prop; malformed props are cleanly discarded without breaking prose.
 */
export function extractStagePropFromNarration(rawText, options = {}) {
    const raw = String(rawText ?? '').replace(/\r\n?/g, '\n');
    const lines = raw.split('\n');
    const kept = [];
    let lastPropIndex = -1;
    let lastPropLine = null;
    let sawProp = false;
    let sawDesign = false;

    for (let i = 0; i < lines.length; i += 1) {
        if (PROP_LINE_RE.test(lines[i])) {
            sawProp = true;
            lastPropIndex = i;
            lastPropLine = lines[i];
            continue;
        }
        if (DESIGN_LINE_RE.test(lines[i])) {
            sawDesign = true;
            continue;
        }
        kept.push(lines[i]);
    }

    if (!sawProp) {
        return sawDesign
            ? { text: kept.join('\n').trim(), prop: null, discarded: true, reason: 'design_without_prop' }
            : { text: raw, prop: null, discarded: false, reason: null };
    }

    // Require the @prop line to be trailing (ignoring blank lines and its @design line after it).
    let trailing = true;
    let designLine = null;
    for (let i = lastPropIndex + 1; i < lines.length; i += 1) {
        if (DESIGN_LINE_RE.test(lines[i])) {
            designLine = lines[i];
            continue;
        }
        if (lines[i].trim()) {
            trailing = false;
            break;
        }
    }

    const strippedText = kept.join('\n').trim();
    if (!trailing) {
        return { text: strippedText, prop: null, discarded: true, reason: 'not_trailing' };
    }

    const parsed = parseStagePropLine(lastPropLine, options);
    if (!parsed.ok) {
        return { text: strippedText, prop: null, discarded: true, reason: parsed.reason };
    }
    const design = designLine ? parsePropDesignLine(designLine, parsed.prop.blocks.length).design : null;
    const prop = design ? { ...parsed.prop, design } : parsed.prop;
    return { text: strippedText, prop, discarded: false, reason: null };
}

export function formatStagePropText(prop) {
    const valid = publicStageProp(prop);
    if (!valid) return '';
    return stagePropPlainText(valid);
}
