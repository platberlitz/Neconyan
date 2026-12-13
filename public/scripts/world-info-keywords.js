import { parseWorldInfoKeyRegex } from './world-info-scan-core.js';

/**
 * Tokenizes a comma-separated World Info keyword input incrementally.
 *
 * A slash-delimited regex (`/pattern/flags`) may contain commas only when `/` is the
 * first non-whitespace character of the token and the completed slice is accepted by
 * `parseWorldInfoKeyRegex`. Slashes inside plain keywords are ordinary characters.
 * Unclosed leading-slash input stays in `term` so interactive typing in Select2 is not
 * split mid-regex.
 *
 * @param {unknown} term - Current input text
 * @param {(token: string) => void} onToken - Invoked for each completed non-empty token
 * @returns {{ term: string }} Remaining untokenized text
 */
export function tokenizeWorldInfoKeywords(term, onToken) {
    let current = String(term ?? '');
    let tokenStarted = false;
    let insideRegex = false;
    let regexClosed = false;
    let escaped = false;

    for (let i = 0; i < current.length; i++) {
        const char = current[i];

        if (!tokenStarted) {
            if (/\s/.test(char)) {
                continue;
            }
            if (char === ',') {
                current = current.slice(i + 1);
                i = -1;
                continue;
            }
            tokenStarted = true;
            if (char === '/') {
                insideRegex = true;
                continue;
            }
        } else if (insideRegex && !regexClosed) {
            if (escaped) {
                escaped = false;
                continue;
            }
            if (char === '\\') {
                escaped = true;
                continue;
            }
            if (char === '/') {
                regexClosed = true;
                continue;
            }
            continue;
        }

        if (char === ',') {
            const token = current.slice(0, i).trim();
            if (token) {
                if (token.startsWith('/') && !parseWorldInfoKeyRegex(token)) {
                    const firstComma = current.indexOf(',');
                    const head = current.slice(0, firstComma).trim();
                    if (head) {
                        onToken(head);
                    }
                    current = current.slice(firstComma + 1);
                } else {
                    onToken(token);
                    current = current.slice(i + 1);
                }
            } else {
                current = current.slice(i + 1);
            }
            tokenStarted = false;
            insideRegex = false;
            regexClosed = false;
            escaped = false;
            i = -1;
        }
    }

    return { term: current };
}

/**
 * Splits a complete comma-separated World Info keyword string into trimmed keywords
 * and standalone slash-delimited regexes.
 *
 * @param {unknown} input - One or more keywords or regexes, separated by commas
 * @returns {string[]} Non-empty keywords and regexes
 */
export function splitWorldInfoKeywords(input) {
    /** @type {string[]} */
    const keywords = [];
    const push = (/** @type {string} */ token) => {
        if (token) {
            keywords.push(token);
        }
    };

    let remainder = String(input ?? '');
    while (remainder) {
        const { term } = tokenizeWorldInfoKeywords(remainder, push);
        const finalTerm = term.trim();
        if (!finalTerm) {
            break;
        }
        if (finalTerm.startsWith('/') && !parseWorldInfoKeyRegex(finalTerm)) {
            const commaIndex = term.indexOf(',');
            if (commaIndex >= 0) {
                push(term.slice(0, commaIndex).trim());
                remainder = term.slice(commaIndex + 1);
                continue;
            }
        }
        push(finalTerm);
        break;
    }

    return keywords;
}
