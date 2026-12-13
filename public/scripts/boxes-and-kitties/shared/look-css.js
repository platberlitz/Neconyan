export const LOOK_CSS_MAX_BYTES = 4096;
export const LOOK_CSS_MAX_RULES = 32;
export const LOOK_CSS_MAX_DECLS = 128;
export const LOOK_CSS_MAX_SELECTORS_PER_RULE = 4;
export const LOOK_CSS_MAX_VALUE_LEN = 160;
export const LOOK_SCOPES = Object.freeze(['play', 'preview', 'history']);

export const ALLOWED_LOOK_CLASSES = Object.freeze([
    '.bk-bubble',
    '.bk-bubble-name',
    '.bk-bubble-text',
    '.bk-bubble-meta',
    '.bk-bubble-portrait',
    '.bk-scene-title',
    '.bk-scene-location',
    '.bk-scene-card',
    '.bk-stage',
    '.bk-stage-frame',
    '.bk-stage-overlay',
    '.bk-actor-frame',
    '.bk-actor-name',
    '.bk-actor-plate',
    '.bk-manuscript',
    '.bk-page-card',
    '.bk-scroll-line',
    '.bk-choice-card',
    '.bk-plaque',
]);

const ALLOWED_CLASS_SET = new Set(ALLOWED_LOOK_CLASSES);

const ALLOWED_ATTRS = Object.freeze({
    'data-bk-role': new Set(['gm', 'player', 'party', 'npc', 'narrator']),
    'data-bk-tone': new Set(['normal', 'exclaim', 'question', 'shout-question', 'whisper', 'thought', 'callout']),
    'data-bk-bubble': new Set(['storybook', 'classic-vn', 'crisp-pill', 'comic-manga', 'parchment']),
});

export const ALLOWED_LOOK_PROPERTIES = Object.freeze([
    'background',
    'background-color',
    'color',
    'border',
    'border-color',
    'border-width',
    'border-style',
    'border-radius',
    'border-top',
    'border-right',
    'border-bottom',
    'border-left',
    'border-top-color',
    'border-right-color',
    'border-bottom-color',
    'border-left-color',
    'box-shadow',
    'text-shadow',
    'font-style',
    'font-weight',
    'letter-spacing',
    'line-height',
    'text-transform',
    'padding',
    'padding-top',
    'padding-right',
    'padding-bottom',
    'padding-left',
    'outline',
    'outline-color',
    'outline-style',
    'outline-width',
    'outline-offset',
    'gap',
]);

const ALLOWED_PROPERTY_SET = new Set(ALLOWED_LOOK_PROPERTIES);

const FORBIDDEN_VALUE_PATTERNS = [
    'url(',
    '@import',
    'expression(',
    'javascript:',
    'vbscript:',
    'data:',
    'behavior:',
    '-moz-binding',
    '!important',
    '</',
    '<style',
    '<script',
    '/*',
    '*/',
    '//',
    '\\',
];

const SAFE_FUNCTIONS = new Set([
    'rgb',
    'rgba',
    'hsl',
    'hsla',
    'color-mix',
    'var',
    'linear-gradient',
    'radial-gradient',
    'calc',
    'min',
    'max',
    'clamp',
]);

function utf8ByteLength(text) {
    let bytes = 0;
    for (let i = 0; i < text.length; i += 1) {
        const code = text.charCodeAt(i);
        if (code < 0x80) bytes += 1;
        else if (code < 0x800) bytes += 2;
        else if (code >= 0xd800 && code <= 0xdbff) {
            bytes += 4;
            i += 1;
        } else bytes += 3;
    }
    return bytes;
}

function stripComments(source, warnings) {
    let out = '';
    let i = 0;
    let sawComment = false;
    while (i < source.length) {
        if (source[i] === '/' && source[i + 1] === '*') {
            sawComment = true;
            const end = source.indexOf('*/', i + 2);
            if (end === -1) break;
            i = end + 2;
            continue;
        }
        out += source[i];
        i += 1;
    }
    if (sawComment) warnings.push('Comments were stripped from custom CSS.');
    return out;
}

function parseSelector(raw) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > 120) return null;
    if (/[\s>+~:#*]/.test(trimmed)) return null;
    const firstBracket = trimmed.indexOf('[');
    const baseClass = firstBracket === -1 ? trimmed : trimmed.slice(0, firstBracket);
    if (!ALLOWED_CLASS_SET.has(baseClass)) return null;
    if (firstBracket === -1) return baseClass;

    let rest = trimmed.slice(firstBracket);
    const quals = [];
    while (rest.length > 0) {
        if (quals.length >= 2) return null;
        if (!rest.startsWith('[')) return null;
        const close = rest.indexOf(']');
        if (close === -1) return null;
        const inner = rest.slice(1, close);
        const eq = inner.indexOf('=');
        if (eq === -1) return null;
        const attr = inner.slice(0, eq).trim();
        const allowedValues = ALLOWED_ATTRS[attr];
        if (!allowedValues) return null;
        let val = inner.slice(eq + 1).trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith('\'') && val.endsWith('\''))) {
            val = val.slice(1, -1);
        }
        if (!allowedValues.has(val)) return null;
        quals.push(`[${attr}="${val}"]`);
        rest = rest.slice(close + 1);
    }
    return `${baseClass}${quals.join('')}`;
}

function checkBalancedParensAndFunctions(value) {
    let depth = 0;
    for (let i = 0; i < value.length; i += 1) {
        const ch = value[i];
        if (ch === '(') {
            depth += 1;
            if (depth > 4) return false;
            let j = i - 1;
            while (j >= 0 && /[a-zA-Z0-9_-]/.test(value[j])) j -= 1;
            const fnName = value.slice(j + 1, i).toLowerCase();
            if (!fnName || !SAFE_FUNCTIONS.has(fnName)) return false;
            if (fnName === 'var') {
                const close = value.indexOf(')', i + 1);
                if (close === -1) return false;
                const inside = value.slice(i + 1, close).trim();
                const varName = inside.split(',')[0].trim();
                if (!/^--(?:neco|bk)-[a-z0-9-]+$/.test(varName)) return false;
            }
        } else if (ch === ')') {
            depth -= 1;
            if (depth < 0) return false;
        }
    }
    return depth === 0;
}

function sanitizeValue(rawValue) {
    const trimmed = rawValue.trim().replace(/\s+/g, ' ');
    if (!trimmed || trimmed.length > LOOK_CSS_MAX_VALUE_LEN) return null;
    if (/[{};"'\r\n<>]/.test(trimmed)) return null;
    const lower = trimmed.toLowerCase();
    for (const bad of FORBIDDEN_VALUE_PATTERNS) {
        if (lower.includes(bad)) return null;
    }
    if (!/^[a-zA-Z0-9#(),.%+\-\s/]+$/.test(trimmed)) return null;
    if (!checkBalancedParensAndFunctions(trimmed)) return null;
    return trimmed;
}

function skipAtRule(text, start) {
    let i = start;
    let depth = 0;
    while (i < text.length) {
        const ch = text[i];
        if (ch === ';' && depth === 0) return i + 1;
        if (ch === '{') depth += 1;
        else if (ch === '}') {
            depth -= 1;
            if (depth <= 0) return i + 1;
        }
        i += 1;
    }
    return text.length;
}

export function normalizeLookStyle(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { enabled: false, css: '' };
    }
    const enabled = raw.enabled === true;
    const css = typeof raw.css === 'string' ? raw.css : '';
    return { enabled, css };
}

export function checkLookStyle(raw) {
    if (raw === undefined || raw === null) return { ok: true, value: { enabled: false, css: '' } };
    if (typeof raw !== 'object' || Array.isArray(raw)) {
        return { ok: false, code: 'bad_ui_style', detail: 'Style must be an object.' };
    }
    for (const key of Object.keys(raw)) {
        if (key !== 'enabled' && key !== 'css') {
            return { ok: false, code: 'bad_ui_style', detail: `Unknown style field ${key}.` };
        }
    }
    if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') {
        return { ok: false, code: 'bad_ui_style', detail: 'Style enabled flag must be true or false.' };
    }
    if (raw.css !== undefined && typeof raw.css !== 'string') {
        return { ok: false, code: 'bad_ui_style', detail: 'Style CSS must be text.' };
    }
    const css = raw.css ?? '';
    if (/<\/?\s*(?:script|style)/i.test(css)) {
        return {
            ok: false,
            code: 'bad_ui_style',
            detail: 'Custom CSS cannot contain HTML or script tags.',
        };
    }
    const bytes = utf8ByteLength(css);
    if (bytes > LOOK_CSS_MAX_BYTES) {
        return {
            ok: false,
            code: 'look_css_too_large',
            detail: `Custom CSS must be ${LOOK_CSS_MAX_BYTES} bytes or smaller.`,
        };
    }
    return { ok: true, value: { enabled: raw.enabled === true, css } };
}

export function compileLookCss(source, options = {}) {
    const raw = typeof source === 'string' ? source : '';
    const requestedScopes = Array.isArray(options.scopes) && options.scopes.length > 0
        ? options.scopes.filter((s) => LOOK_SCOPES.includes(s))
        : LOOK_SCOPES;
    const scopes = requestedScopes.length > 0 ? requestedScopes : LOOK_SCOPES;
    const bytes = utf8ByteLength(raw);
    const warnings = [];

    if (!raw.trim()) {
        return { ok: true, css: '', warnings, ruleCount: 0, declCount: 0, bytes };
    }
    if (bytes > LOOK_CSS_MAX_BYTES) {
        return {
            ok: false,
            css: '',
            warnings: [`Custom CSS exceeds the ${LOOK_CSS_MAX_BYTES}-byte limit.`],
            ruleCount: 0,
            declCount: 0,
            bytes,
        };
    }

    const text = stripComments(raw, warnings);
    const outRules = [];
    let totalDecls = 0;
    let i = 0;

    while (i < text.length) {
        while (i < text.length && /\s/.test(text[i])) i += 1;
        if (i >= text.length) break;

        if (text[i] === '@') {
            warnings.push('At-rules such as @import or @media are blocked in custom CSS.');
            i = skipAtRule(text, i);
            continue;
        }

        const open = text.indexOf('{', i);
        if (open === -1) {
            warnings.push('Ignored incomplete text outside a CSS rule.');
            break;
        }
        const rawSelectorList = text.slice(i, open).trim();
        const close = text.indexOf('}', open + 1);
        if (close === -1) {
            warnings.push('Ignored unclosed CSS rule.');
            break;
        }
        const body = text.slice(open + 1, close);
        i = close + 1;

        if (body.includes('{')) {
            warnings.push('Nested CSS rules are not supported and were skipped.');
            continue;
        }
        if (outRules.length >= LOOK_CSS_MAX_RULES) {
            warnings.push(`Stopped after ${LOOK_CSS_MAX_RULES} rules.`);
            break;
        }

        const selectorParts = rawSelectorList.split(',').map((s) => s.trim()).filter(Boolean);
        if (selectorParts.length > LOOK_CSS_MAX_SELECTORS_PER_RULE) {
            warnings.push(`A rule listed more than ${LOOK_CSS_MAX_SELECTORS_PER_RULE} selectors; extras were skipped.`);
        }
        const acceptedSelectors = [];
        for (const part of selectorParts.slice(0, LOOK_CSS_MAX_SELECTORS_PER_RULE)) {
            const parsed = parseSelector(part);
            if (parsed) acceptedSelectors.push(parsed);
            else warnings.push(`Skipped disallowed selector "${part.slice(0, 48)}".`);
        }
        if (acceptedSelectors.length === 0) continue;

        const decls = [];
        for (const entry of body.split(';')) {
            const trimmed = entry.trim();
            if (!trimmed) continue;
            if (totalDecls >= LOOK_CSS_MAX_DECLS) {
                warnings.push(`Stopped after ${LOOK_CSS_MAX_DECLS} declarations.`);
                break;
            }
            const colon = trimmed.indexOf(':');
            if (colon === -1) {
                warnings.push(`Skipped malformed declaration "${trimmed.slice(0, 40)}".`);
                continue;
            }
            const prop = trimmed.slice(0, colon).trim().toLowerCase();
            const val = trimmed.slice(colon + 1);
            if (!ALLOWED_PROPERTY_SET.has(prop)) {
                warnings.push(`Skipped restricted property "${prop}".`);
                continue;
            }
            const cleanVal = sanitizeValue(val);
            if (!cleanVal) {
                warnings.push(`Skipped unsafe value for "${prop}".`);
                continue;
            }
            decls.push(`${prop}: ${cleanVal}`);
            totalDecls += 1;
        }

        if (decls.length === 0) continue;

        const scopedSelectors = [];
        for (const scope of scopes) {
            for (const sel of acceptedSelectors) {
                scopedSelectors.push(`#bk-root .bk-custom-look-scope[data-bk-look-scope="${scope}"] ${sel}`);
            }
        }
        outRules.push(`${scopedSelectors.join(',\n')} {\n  ${decls.join(';\n  ')};\n}`);
    }

    return {
        ok: true,
        css: outRules.join('\n\n'),
        warnings,
        ruleCount: outRules.length,
        declCount: totalDecls,
        bytes,
    };
}

export function resolveEffectiveLook({ campaignUi = null, deviceUi = null, accountUi = null, fallbackUi = null } = {}) {
    if (campaignUi && typeof campaignUi === 'object') {
        return { source: 'campaign', ui: campaignUi };
    }
    if (deviceUi && typeof deviceUi === 'object') {
        return { source: 'device', ui: deviceUi };
    }
    if (accountUi && typeof accountUi === 'object') {
        return { source: 'account', ui: accountUi };
    }
    return { source: 'preset', ui: fallbackUi };
}
