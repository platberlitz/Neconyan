import { Buffer } from 'node:buffer';
import yaml from 'yaml';

// Takes keys out of what an AI provider says when it refuses a request. src/util.js uses this file, and server start-up
// loads that from a copy of src/ alone, so nothing here may come from public/ (packages may). secrets.js says how to read the saved keys.

const HIDDEN = '[redacted]';
const MAX_EVENT = 64 * 1024;
/** Fields that hold the model's own words, or the list of models. An error beside them is cleaned, they are not. */
const REPLY_FIELDS = new Set(['choices', 'candidates', 'content', 'output', 'delta', 'models', 'data']);
/** Fields that say what kind of error it is, which other code reads. */
const CODE_FIELDS = new Set(['code', 'type', 'status', 'finish_reason', 'finishReason', 'blockReason']);
const CREDENTIAL_NAME = /auth|key|token|secret|password|cookie/i;
/** A JSON field with such a name holds a credential, whatever its form. Not max_tokens, token_count or key_id. */
const SECRET_FIELD = /(?:api[_-]?key|(?:access|refresh|auth)[_-]?token|authorization|password|passwd|secret|cookie)$/i;

let readSavedKeys = () => [];

/** @param {(directories: object) => unknown[]} reader Reads every key the account has saved */
export function setSavedKeyReader(reader) {
    readSavedKeys = reader;
}

/** Drops an unfinished last word, which can be part of a key. Searched from the end, because one long word can fill the text. */
export function dropCutWord(text) {
    let end = text.length;
    while (end > 0 && !/\s/.test(text[end - 1])) end--;
    return text.slice(0, end).trim();
}

/** Whether a cleaned text was nothing but a key, so it explains nothing. */
export function onlyHidden(text) {
    return text.includes(HIDDEN) && !/[\p{L}\p{N}]/u.test(text.replaceAll(HIDDEN, ''));
}

/**
 * Hides these exact values, then anything that has the form of a credential. The text may be hostile, so no pattern may read the
 * same characters again and again: a query is found from its '?', and a run without a digit is passed over whole.
 */
export function hideCredentials(text, values = []) {
    let result = text;
    for (const value of values) result = result.split(value).join(HIDDEN);
    return result
        // These few words are prose, such as 'your Bearer token'. So is any plain word after Basic: a real credential there is base64.
        .replace(/\b(Bearer|Basic)(?:\s|%20|\+){1,9}(?!(?:access|account|auth(?:entication|orization)?|credentials?|header|is|key|model|or|plan|realm|scheme|subscription|tier|tokens?|user)[.,;:'")]{0,3}(?:\s|$))([^\s,;"']+)/gi,
            (match, scheme, word) => /^basic$/i.test(scheme) && /^[a-z]{1,20}[.:!?)]{0,2}$/.test(word) ? match : `${scheme} ${HIDDEN}`)
        .replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|authorization|password|passwd|secret|cookie)\s{0,9}["']?\s{0,9}[:=]\s{0,9})(?:"[^"]*(?:"|$)|'[^']*(?:'|$)|[^\s,;}]+)/gi, `$1${HIDDEN}`)
        .replace(/\b(?:sk|sess)-[a-zA-Z0-9_-]{12,}/g, HIDDEN)
        .replace(/(https?:\/\/)[^\s/@]+@/gi, `$1${HIDDEN}@`)
        .replace(/(?<=(?:https?|file):\/\/[^\s?#)]{1,2000})[?#][^\s)]*/gi, `?${HIDDEN}`)
        .replace(/(?<=\/[\w/.-]{1,2000})\?[^\s)]*/g, query => query.includes('=') ? `?${HIDDEN}` : query)
        // A key named in prose, such as 'Incorrect API key provided: ...'. It must directly follow the word and hold a digit, so
        // most model names stay. Then the usual beginnings of provider keys, longer than any part of a model name or code.
        .replace(/(?<=\b(?:key|token|password)(?:\s{1,9}provided)?(?:\s{0,9}[:=]\s{0,9}|\s{1,9})["'`]?)(?!https?:)[^\s"'`,;]{12,}/gi, word => /\d/.test(word) ? HIDDEN : word)
        .replace(/\b(?:(?:gsk|hf|r8|fw)_|(?:xai|pplx)-)[A-Za-z0-9]{20,}|\b(?:AIza|nvapi-)[\w-]{20,}/g, HIDDEN);
}

/** Credentials in the Custom headers field, which the app reads as YAML (see mergeObjectWithYaml). */
function headerCredentials(text) {
    let entries = [];
    try {
        entries = [yaml.parse(text)].flat().flatMap(item => item && typeof item === 'object' ? Object.entries(item) : []);
    } catch { /* Not YAML. */ }
    // The app sends no header from a field it cannot read, but a key typed there is still private.
    if (!entries.length) entries = text.split(/\r?\n/).map(line => [line.split(':', 1)[0], line.slice(line.indexOf(':') + 1)]);
    return entries.filter(([name]) => CREDENTIAL_NAME.test(name))
        .map(([, value]) => String(value ?? '').trim().replace(/^["']|["',]+$/g, '').replace(/^(?:Bearer|Basic)\s+/i, ''));
}

/** The values to hide for this request: all saved keys, a reverse proxy password and credentials in Custom headers. */
function privateValues(request) {
    const directories = request?.user?.directories;
    const values = [
        ...directories ? readSavedKeys(directories) : [],
        request?.body?.proxy_password,
        ...headerCredentials(String(request?.customApi?.includeHeaders ?? request?.body?.custom_include_headers ?? '')),
    ];
    // Placeholder keys such as 'none' are ordinary words, so only values long enough to be a key are hidden.
    return [...new Set(values.map(value => typeof value === 'string' ? value.trim() : '').filter(value => value.length >= 8))]
        .sort((a, b) => b.length - a.length);
}

/** One cleaner per error, so the saved keys are read once. Without them nothing can vouch for the text, and only codes stay. */
function createCleaner(request) {
    let values;
    try { values = privateValues(request); } catch { /* The saved keys cannot be read. */ }
    const clean = (text, name) => {
        if (/^\s*[[{]/.test(text) && /[\]}]$/.test(text.trimEnd())) {
            try {
                const data = JSON.parse(text), after = JSON.stringify(cleanValue(data, clean));
                return after === JSON.stringify(data) ? text : after;
            } catch { /* Ordinary text that starts with a bracket, or JSON too deep to walk. */ }
        }
        if (SECRET_FIELD.test(name) && /^\S+$/.test(text)) return HIDDEN;
        if (!text || !values && !(CODE_FIELDS.has(name) && /^[a-z_]{1,40}$/i.test(text))) return text && HIDDEN;
        return hideCredentials(text, values);
    };
    return clean;
}

function cleanValue(value, clean, skip, name) {
    if (typeof value === 'string') return clean(value, name);
    if (Array.isArray(value)) return value.map(item => cleanValue(item, clean));
    if (!value || typeof value !== 'object') return value;
    // Some providers put the error inside a choice or a delta. Only that field is changed there.
    const inner = item => item?.error ? { ...item, error: cleanValue(item.error, clean) } : item;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => {
        if (!skip?.has(key) || key === 'data' && !Array.isArray(item)) return [key, cleanValue(item, clean, undefined, key)];
        return [key, key === 'choices' && Array.isArray(item) ? item.map(inner) : key === 'delta' ? inner(item) : item];
    }));
}

/** An error text or a refused reply's body. JSON keeps its shape, codes and numbers; text with nothing to hide comes back as it was. */
export function cleanProviderText(request, text) {
    return typeof text === 'string' && text ? createCleaner(request)(text) : text;
}

function isErrorData(data, eventType) {
    return Boolean(data && typeof data === 'object' && (eventType === 'error' || data.type === 'error' || data.error || data.quota_error
        || data.detail || data.response?.error || data.delta?.error || typeof data.message === 'string'
        || Array.isArray(data.choices) && data.choices.some(choice => choice?.error)));
}

/** Parsed reply data. Only an error is changed, and never the model's own words beside it. */
export function cleanProviderData(request, data, eventType = '') {
    if (Array.isArray(data)) return data.map(item => isErrorData(item, eventType) ? cleanValue(item, createCleaner(request), REPLY_FIELDS) : item);
    return isErrorData(data, eventType) ? cleanValue(data, createCleaner(request), REPLY_FIELDS) : data;
}

function cleanEvent(request, bytes) {
    // Nearly every event stops here, without being decoded.
    if (!['error', '"message"', '"detail"'].some(word => bytes.includes(word))) return bytes;
    const lines = bytes.toString('utf8').split(/\r\n|\r|\n/);
    const isData = line => line.startsWith('data:');
    const type = lines.find(line => line.startsWith('event:'))?.slice(6).trim();
    const streamed = lines.some(isData);
    const raw = streamed ? lines.filter(isData).map(line => line.slice(5).trimStart()).join('\n') : lines.join('\n');
    const cleanJson = text => {
        const data = JSON.parse(text), after = JSON.stringify(cleanProviderData(request, data, type));
        return after === JSON.stringify(data) ? text : after;
    };
    let after;
    try {
        after = cleanJson(raw);
    } catch (error) {
        if (error instanceof RangeError) return Buffer.alloc(0); // Too deep to walk, so nothing can read it either.
        // Not JSON as a whole: words, or an error with another data line such as [DONE] right after it.
        after = type === 'error' ? cleanProviderText(request, raw) : raw.split('\n').map(line => {
            try { return cleanJson(line); } catch { return line; }
        }).join('\n');
    }
    if (after === raw) return bytes;
    if (!streamed) return Buffer.from(after);
    const rest = lines.filter(line => line && !isData(line));
    return Buffer.from([...rest, ...after.split('\n').map(line => `data: ${line}`)].join('\n') + '\n\n');
}

/** Where the event that starts at or before `from` ends, after its blank line. A line ends with LF, CRLF or a CR alone. */
function eventEnd(bytes, from) {
    for (let index = from; index < bytes.length; index++) {
        if (bytes[index] !== 10 && bytes[index] !== 13) continue;
        const bareReturn = bytes[index] === 13 && bytes[index + 1] !== 10;
        const next = bytes[index] === 13 && !bareReturn ? index + 2 : index + 1;
        if (bytes[next] === 10) return next + 1;
        if (bytes[next] !== 13) continue;
        if (bytes[next + 1] === 10) return next + 2;
        // The last CR received can be half of a CRLF, unless this stream ends its lines with a CR.
        if (bareReturn || next + 1 < bytes.length) return next + 1;
    }
    return -1;
}

/**
 * Cleans the error events of a stream on their way through. Every other byte leaves as it came. An event is held only until its
 * blank line arrives, which is when a reader can first use it. One longer than 64 KB is no error and goes straight on.
 * @param {object} request Request the stream answers
 * @returns {{ push: (chunk: Buffer|string) => Buffer, flush: () => Buffer }}
 */
export function createErrorEventFilter(request) {
    let held = Buffer.alloc(0);
    let passing = false;
    return {
        push(chunk) {
            const incoming = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            const bytes = held.length ? Buffer.concat([held, incoming]) : incoming;
            const out = [];
            let start = 0;
            for (let end = eventEnd(bytes, Math.max(0, held.length - 3)); end !== -1; end = eventEnd(bytes, end)) {
                const event = bytes.subarray(start, end);
                out.push(passing ? event : cleanEvent(request, event));
                passing = false;
                start = end;
            }
            held = bytes.subarray(start);
            if (passing || held.length > MAX_EVENT) {
                passing = true;
                // The blank line that ends this event can still be split across chunks.
                const keep = Math.max(0, held.length - 3);
                out.push(held.subarray(0, keep));
                held = held.subarray(keep);
            }
            return out.length === 1 ? out[0] : Buffer.concat(out);
        },
        flush() {
            const rest = passing ? held : cleanEvent(request, held);
            held = Buffer.alloc(0);
            return rest;
        },
    };
}
