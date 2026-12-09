// Shared helpers for Architect calls that answer with one JSON object.

import { promptLikeScore, sanitiseText } from '../prompts/sanitise.js';
import { StepParseError } from './narrative.js';

/** The first JSON object in a reply; the '{' prefill may be missing from the text. */
export function firstObject(text) {
    const raw = String(text ?? '').replace(/^\s*```(?:json)?/i, '');
    const full = raw.trimStart().startsWith('{') ? raw : `{${raw}`;
    const start = full.indexOf('{');
    const end = full.lastIndexOf('}');
    if (start < 0 || end <= start) throw new StepParseError(['bad-json']);
    try {
        const value = JSON.parse(full.slice(start, end + 1));
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('shape');
        return value;
    } catch {
        throw new StepParseError(['bad-json']);
    }
}

/** One short line of model text, cleaned; '' when it is empty or reads like instructions. */
export function cleanLine(value, max) {
    if (typeof value !== 'string') return '';
    const text = sanitiseText(value, { max, stripInstructions: true }).replace(/\s+/g, ' ').trim();
    if (!text || promptLikeScore(text) >= 0.5) return '';
    return text;
}

/** A list of exactly `count` cleaned lines, or null with an error code pushed. */
export function cleanLines(list, count, max, errors, code) {
    if (!Array.isArray(list) || list.length !== count) {
        errors.push(`${code}:count`);
        return null;
    }
    const lines = list.map(item => cleanLine(item, max));
    if (lines.some(line => !line)) {
        errors.push(`${code}:text`);
        return null;
    }
    return lines;
}
