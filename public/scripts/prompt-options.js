/**
 * Options inside one prompt: named pieces of text, grouped in sets, that are switched on and off.
 * `prompt.content` always holds the compiled text, so generation, the server and other apps read
 * an ordinary prompt. Comment markers show which part of it Neconyan rebuilds.
 * Keep this module free of imports and DOM access: the server and the tests load it too.
 */

export const PROMPT_OPTIONS_FIELD = 'neconyan_options';
export const PROMPT_OPTIONS_FOLD_AFTER = 6;
export const PROMPT_OPTIONS_MAX_SETS = 24;
export const PROMPT_OPTIONS_MAX_OPTIONS = 60;
export const PROMPT_OPTIONS_NAME_LENGTH = 60;

const ALL_KEY = 'all';
const UNNAMED_LABEL_LENGTH = 24;
const ID_PATTERN = /^[a-z0-9]{1,12}$/;
const BLOCK_REGEX = /\{\{\/\/ nn-options(?: ([a-z0-9]{1,12}))?\}\}([\s\S]*?)\{\{\/\/ \/nn-options\}\}/g;
const MARKER_REGEX = /\{\{\/\/ (?:nn-options(?: [a-z0-9]{1,12})?|\/nn-options)\}\}/g;
const TOKEN_REGEX = /\{\{options(?:::([^{}]*))?\}\}/gi;

/** Removes the marker comments and keeps the text between them. */
export function stripPromptOptionMarkers(content) {
    let text = String(content ?? '');
    // Removing one marker can join the halves of another.
    for (let previous = null; previous !== text;) {
        previous = text;
        text = text.replace(MARKER_REGEX, '');
    }
    return text;
}

/** @param {Set<string>} [taken] */
export function createPromptOptionId(taken = new Set()) {
    let id;
    do {
        id = Array.from({ length: 6 }, () => Math.floor(Math.random() * 36).toString(36)).join('');
    } while (taken.has(id));
    return id;
}

function claimId(value, taken) {
    const id = typeof value === 'string' && ID_PATTERN.test(value) && value !== ALL_KEY && !taken.has(value) ? value : createPromptOptionId(taken);
    taken.add(id);
    return id;
}

/** Braces would end the {{options::Name}} placeholder early. */
function cleanName(value) {
    return typeof value === 'string' ? value.replace(/[{}]/g, '').replace(/\s+/g, ' ').trim().slice(0, PROMPT_OPTIONS_NAME_LENGTH).trim() : '';
}

/**
 * A clean copy of a stored options field, without blank options and empty sets.
 * @returns {{version: 1, sets: object[], auto?: true, frames?: Record<string, [string, string]>}|null}
 */
export function normalisePromptOptions(value) {
    if (!value || typeof value !== 'object' || !Array.isArray(value.sets)) return null;
    const taken = new Set();
    const sets = [];
    for (const source of value.sets.slice(0, PROMPT_OPTIONS_MAX_SETS)) {
        if (!source || typeof source !== 'object' || !Array.isArray(source.options)) continue;
        const pick = source.pick === 'one' ? 'one' : 'any';
        const entries = source.options
            .filter(option => option && typeof option === 'object')
            .map(option => ({ id: option.id, name: cleanName(option.name), text: typeof option.text === 'string' ? stripPromptOptionMarkers(option.text) : '', on: option.on === true }))
            .filter(option => option.name || option.text.trim())
            .slice(0, PROMPT_OPTIONS_MAX_OPTIONS);
        if (!entries.length) continue;
        const id = claimId(source.id, taken);
        let chosen = false;
        const options = entries.map(option => {
            const on = option.on && !(pick === 'one' && chosen);
            chosen ||= on;
            return { ...option, id: claimId(option.id, taken), on };
        });
        sets.push({ id, name: cleanName(source.name), pick, options });
    }
    if (!sets.length) return null;
    const result = { version: 1, sets };
    if (value.auto === true) result.auto = true;
    const frames = Object.entries(value.frames && typeof value.frames === 'object' ? value.frames : {})
        .filter(([key, frame]) => ID_PATTERN.test(key) && Array.isArray(frame) && frame.length === 2 && frame.every(part => typeof part === 'string'))
        .map(([key, frame]) => [key, frame.map(stripPromptOptionMarkers)]);
    if (frames.length) result.frames = Object.fromEntries(frames);
    return result;
}

export function hasPromptOptions(prompt) {
    return Boolean(prompt && !prompt.marker && normalisePromptOptions(prompt[PROMPT_OPTIONS_FIELD]));
}

/** Matched {{...}} pairs. A stray opener or closer is skipped. */
function macroSpans(text) {
    const open = [];
    const spans = [];
    for (const match of text.matchAll(/\{\{|\}\}/g)) {
        if (match[0] === '{{') open.push(match.index);
        else if (open.length) spans.push({ start: open.pop(), end: match.index + 2 });
    }
    return spans;
}

/** Placeholders in the template, each with the outermost macro around it. */
function findTokens(template, sets) {
    const spans = macroSpans(template);
    const tokens = [];
    for (const match of template.matchAll(TOKEN_REGEX)) {
        const start = match.index;
        const end = start + match[0].length;
        const frame = spans
            .filter(span => span.start < start && span.end > end)
            .reduce((widest, span) => (!widest || span.start < widest.start ? span : widest), null);
        if (frame && template.startsWith('{{//', frame.start)) continue;
        const name = cleanName(match[1]);
        const set = name ? sets.find(candidate => candidate.name.toLowerCase() === name.toLowerCase()) : null;
        tokens.push({ start, end, frame, name, key: name ? set?.id ?? null : ALL_KEY });
    }
    return tokens;
}

function checkTokens(tokens) {
    const errors = [];
    const rejected = [];
    const keys = new Set();
    const frames = new Set();
    for (const token of tokens) {
        let error = null;
        if (token.key === null) error = { code: 'unknown-set', name: token.name };
        else if (keys.has(token.key)) error = token.key === ALL_KEY ? { code: 'duplicate-all' } : { code: 'duplicate-set', name: token.name };
        else if (token.frame && frames.has(token.frame.start)) error = { code: 'shared-frame' };
        if (error) {
            errors.push(error);
            rejected.push(token);
            continue;
        }
        keys.add(token.key);
        if (token.frame) frames.add(token.frame.start);
    }
    return { errors, rejected };
}

function block(key, text) {
    return `{{// nn-options${key === ALL_KEY ? '' : ` ${key}`}}}${text}{{// /nn-options}}`;
}

function onTexts(sets) {
    return sets.flatMap(set => set.options).filter(option => option.on && option.text.trim()).map(option => option.text).join('\n');
}

/**
 * Builds the stored text from the text the user edits. Placeholders that cannot be used are
 * reported in `errors` and left out of `content`, so callers that must not fail can carry on.
 * @returns {{content: string, options: object|null, errors: {code: string, name?: string}[]}}
 */
export function compilePromptOptions(template, options) {
    const source = String(template ?? '');
    const normalised = normalisePromptOptions(options);
    if (!normalised) return { content: source, options: null, errors: [] };
    const { sets } = normalised;
    let text = stripPromptOptionMarkers(source);
    let tokens = findTokens(text, sets);
    const { errors, rejected } = checkTokens(tokens);
    if (rejected.length) {
        for (const token of rejected.reverse()) text = text.slice(0, token.start) + text.slice(token.end);
        tokens = findTokens(text, sets);
    }

    const placed = new Set(tokens.map(token => token.key));
    const rest = sets.filter(set => !placed.has(set.id));
    const frames = {};
    let content = '';
    let position = 0;
    for (const { start, end, frame, key } of tokens) {
        const compiled = onTexts(key === ALL_KEY ? rest : sets.filter(set => set.id === key));
        const from = frame?.start ?? start;
        const to = frame?.end ?? end;
        if (frame) frames[key] = [text.slice(from, start), text.slice(end, to)];
        content += text.slice(position, from) + block(key, text.slice(from, start) + compiled + text.slice(end, to));
        position = to;
    }
    content += text.slice(position);

    const result = { version: 1, sets };
    if (rest.length && !placed.has(ALL_KEY)) {
        const compiled = onTexts(rest);
        // The line break stays inside the block, so switching everything off restores the plain text.
        const lineBreak = compiled && text && !text.endsWith('\n') ? '\n' : '';
        content += block(ALL_KEY, lineBreak + compiled);
        result.auto = true;
    }
    if (Object.keys(frames).length) result.frames = frames;
    return { content, options: result, errors };
}

/** The text the user edits: every managed block becomes its placeholder again. */
export function promptOptionsTemplate(content, options) {
    const text = String(content ?? '');
    const normalised = normalisePromptOptions(options);
    if (!normalised) return stripPromptOptionMarkers(text);
    return text.replace(BLOCK_REGEX, (_match, key = ALL_KEY) => {
        if (key === ALL_KEY && normalised.auto) return '';
        const name = normalised.sets.find(set => set.id === key)?.name;
        const token = key === ALL_KEY ? '{{options}}' : name ? `{{options::${name}}}` : '';
        const [before, after] = normalised.frames?.[key] ?? ['', ''];
        return before + token + after;
    });
}

/**
 * Rebuilds the stored text after a load, an import or an edit made elsewhere.
 * Prompts without options are never touched.
 * @returns {boolean} True when the prompt changed
 */
export function reconcilePromptOptions(prompt) {
    if (!hasPromptOptions(prompt)) return false;
    const { content, options } = compilePromptOptions(promptOptionsTemplate(prompt.content, prompt[PROMPT_OPTIONS_FIELD]), prompt[PROMPT_OPTIONS_FIELD]);
    if (content === prompt.content && JSON.stringify(options) === JSON.stringify(prompt[PROMPT_OPTIONS_FIELD])) return false;
    prompt.content = content;
    prompt[PROMPT_OPTIONS_FIELD] = options;
    return true;
}

/** @returns {object|null} New options, or null when nothing changes */
export function togglePromptOption(options, setId, optionId, on) {
    const next = normalisePromptOptions(options);
    const set = next?.sets.find(candidate => candidate.id === setId);
    const option = set?.options.find(candidate => candidate.id === optionId);
    if (!option || option.on === on) return null;
    if (on && set.pick === 'one') {
        for (const other of set.options) other.on = false;
    }
    option.on = on;
    return next;
}

export function countPromptOptions(options) {
    const all = (normalisePromptOptions(options)?.sets ?? []).flatMap(set => set.options);
    return { on: all.filter(option => option.on).length, total: all.length };
}

/** A blank name falls back to the start of the option's text. */
export function promptOptionLabel(option) {
    const name = cleanName(option?.name);
    if (name) return name;
    const text = String(option?.text ?? '').replace(/\s+/g, ' ').trim();
    return text.length > UNNAMED_LABEL_LENGTH ? `${text.slice(0, UNNAMED_LABEL_LENGTH).trim()}…` : text;
}

export function promptOptionFoldKey(identifier, setId) {
    return `${identifier}:${setId}`;
}

/**
 * The chips for one prompt.
 * @param {object} prompt
 * @param {{openSets?: Set<string>, escape: (text: string) => string, labels: {options: string, fewer: string, more: (count: number) => string, count: (count: number) => string}}} view
 * @returns {string} HTML, or '' when the prompt has no options
 */
export function renderPromptOptionsHtml(prompt, { openSets = new Set(), escape, labels }) {
    const options = prompt?.marker ? null : normalisePromptOptions(prompt?.[PROMPT_OPTIONS_FIELD]);
    if (!options) return '';
    const sets = options.sets.map(set => {
        const id = escape(set.id);
        const folds = set.options.length > PROMPT_OPTIONS_FOLD_AFTER;
        const open = folds && openSets.has(promptOptionFoldKey(prompt.identifier, set.id));
        const shown = folds && !open ? set.options.filter(option => option.on) : set.options;
        const hidden = set.options.length - shown.length;
        const chips = shown.map(option => `<button type="button" class="prompt-manager-option-chip" aria-pressed="${option.on}" data-set-id="${id}" data-option-id="${escape(option.id)}"><span class="prompt-manager-option-chip-face"><span class="prompt-manager-option-mark" aria-hidden="true"></span><span class="prompt-manager-option-label">${escape(promptOptionLabel(option))}</span></span></button>`);
        if (open || hidden) {
            const label = open ? labels.fewer : shown.length ? labels.more(hidden) : labels.count(hidden);
            chips.push(`<button type="button" class="prompt-manager-option-more" aria-expanded="${open}" data-set-id="${id}"><span class="prompt-manager-option-chip-face">${escape(label)}<i class="fa-solid ${open ? 'fa-chevron-up' : 'fa-chevron-down'}" aria-hidden="true"></i></span></button>`);
        }
        const name = set.name ? `<span class="prompt-manager-option-set-name">${escape(set.name)}</span>` : '';
        return `<div class="prompt-manager-option-set${set.name ? '' : ' is-unnamed'}" role="group" aria-label="${escape(set.name || labels.options)}" data-pick="${set.pick}" data-set-id="${id}">${name}<span class="prompt-manager-option-chips">${chips.join('')}</span></div>`;
    });
    return `<div class="prompt-manager-options" data-i18n-ignore>${sets.join('')}</div>`;
}
