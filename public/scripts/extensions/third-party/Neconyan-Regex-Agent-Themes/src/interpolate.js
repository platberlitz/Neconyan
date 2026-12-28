/**
 * A local reimplementation of the interpolation half of In-Chat Agents'
 * `applyRegexScript` (regex-scripts.js:205-254), so the preview gallery can render without
 * importing anything from the host. test/interpolate.test.js asserts it agrees with the
 * real engine for every spec and theme.
 *
 * The behaviours that matter and are easy to get wrong:
 *  - `{{match}}` means group 0, like `$0`, even when a digit follows it.
 *  - An unmatched or empty group becomes '', never 'undefined'. So does a group the pattern does not have.
 *  - `$<name>` named groups are supported.
 */

import { RegexDisplayProjection } from './display-projection.js';

/** Mirrors public/scripts/utils.js regexFromString, including its flagless fallback. */
export function regexFromString(input) {
    try {
        const match = String(input ?? '').match(/(\/?)(.+)\1([a-z]*)/i);
        if (!match) {
            return null;
        }
        if (match[3] && !/^(?!.*?(.).*?\1)[gmixXsuUAJ]+$/.test(match[3])) {
            return new RegExp(String(input));
        }
        return new RegExp(match[2], match[3]);
    } catch {
        return null;
    }
}

/**
 * @param {string} text Source text.
 * @param {string} findRegex The script's pattern, in `/…/flags` or bare form.
 * @param {string} replaceString The script's replacement.
 * @param {(value: string) => string} [substituteParams] Macro expander.
 * @param {RegexDisplayProjection | null} [displayProjection] Optional display projection.
 * @param {string[]} [trimStrings] Trim strings to strip from captures.
 */
export function applyOne(text, findRegex, replaceString, substituteParams = value => value, displayProjection = null, trimStrings = []) {
    const compiled = regexFromString(findRegex);
    if (!compiled) {
        return text;
    }

    const activeTrimStrings = Array.isArray(trimStrings) ? trimStrings.filter(item => typeof item === 'string' && item.length > 0) : [];

    const render = (args, getCapture = (_, value) => value) => {
        // The arguments end with the position, the whole text and, only when the pattern names a group, the named groups.
        const namedGroups = args.at(-1) && typeof args.at(-1) === 'object' ? args.at(-1) : null;
        const captureCount = args.length - 3 - (namedGroups ? 1 : 0);
        const replacementTemplate = String(replaceString);
        const template = displayProjection?.markReplacement(replacementTemplate) ?? replacementTemplate;
        const interpolated = template.replaceAll(/{{match}}|\$(\d+)|\$<([^>]+)>/gi, (_, index, name) => {
            const number = Number(index ?? 0);
            const value = name === undefined
                ? (number <= captureCount ? args[number] : undefined)
                : (namedGroups && Object.hasOwn(namedGroups, name) ? namedGroups[name] : undefined);
            if (typeof value !== 'string' || !value) {
                return '';
            }
            let trimmed = value;
            for (const trimString of activeTrimStrings) {
                const resolved = substituteParams(trimString);
                if (typeof resolved === 'string' && resolved.length > 0) {
                    trimmed = trimmed.replaceAll(resolved, '');
                }
            }
            return trimmed === value ? getCapture(name ?? number, trimmed) : trimmed;
        });
        return substituteParams(interpolated);
    };
    return displayProjection
        ? displayProjection.replace(text, compiled, render)
        : text.replace(compiled, (...args) => render(args));
}

/** Runs a themed script list in order, as the display pipeline does. */
export function applyList(text, scripts, substituteParams = value => value, preview = null) {
    let out = String(text);
    const displayProjection = preview?.translate ? new RegexDisplayProjection(preview.translate, preview) : null;
    for (const script of scripts) {
        if (script.disabled || script.promptOnly) {
            continue;
        }
        const displayScript = displayProjection?.prepare(script) ?? script;
        out = applyOne(out, displayScript.findRegex, displayScript.replaceString, substituteParams, displayProjection, displayScript.trimStrings);
    }
    return displayProjection ? displayProjection.finish(out) : out;
}
