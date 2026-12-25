import { regexFromString, replaceWithRegex } from '../../regex-utils.js';
import { preserveRelationshipQuotePair } from '../../relationship-tracker-quotes.js';
import { uuidv4 } from '../../slash-commands/SlashCommandRuntimeUtils.js';
import { RegexDisplayProjection } from '../third-party/Neconyan-Regex-Agent-Themes/src/display-projection.js';

/**
 * @readonly
 * @enum {number}
 */
export const AGENT_REGEX_PLACEMENT = {
    MD_DISPLAY: 0,
    USER_INPUT: 1,
    AI_OUTPUT: 2,
    SLASH_COMMAND: 3,
    WORLD_INFO: 5,
    REASONING: 6,
};

/**
 * @readonly
 * @enum {number}
 */
export const AGENT_REGEX_SUBSTITUTE = {
    NONE: 0,
    RAW: 1,
    ESCAPED: 2,
};

const VALID_REGEX_PLACEMENTS = new Set(Object.values(AGENT_REGEX_PLACEMENT));
const compiledRegexCache = new Map();

function sanitizeRegexMacro(value) {
    return (value && typeof value === 'string')
        ? value.replaceAll(/[\n\r\t\v\f\0.^$*+?{}[\]\\/|()]/gs, function (match) {
            switch (match) {
                case '\n':
                    return '\\n';
                case '\r':
                    return '\\r';
                case '\t':
                    return '\\t';
                case '\v':
                    return '\\v';
                case '\f':
                    return '\\f';
                case '\0':
                    return '\\0';
                default:
                    return '\\' + match;
            }
        })
        : value;
}

function normalizeNullableDepth(value, { allowNegativeOne = false } = {}) {
    if (value === '' || value === null || value === undefined) {
        return null;
    }

    const depth = Number(value);
    if (!Number.isFinite(depth)) {
        return null;
    }

    if (allowNegativeOne && depth >= -1) {
        return depth;
    }

    return depth >= 0 ? depth : null;
}

function getCompiledRegex(regexString) {
    const cached = compiledRegexCache.get(regexString);
    if (cached) {
        if (cached.global || cached.sticky) {
            cached.lastIndex = 0;
        }
        return cached;
    }

    const compiled = regexFromString(regexString);
    if (!compiled) {
        return null;
    }

    if (compiledRegexCache.size >= 1000) {
        const oldest = compiledRegexCache.keys().next().value;
        compiledRegexCache.delete(oldest);
    }

    compiledRegexCache.set(regexString, compiled);
    return compiled;
}

/**
 * Creates a default ST-style agent regex script.
 * @returns {import('../../char-data.js').RegexScriptData}
 */
export function createDefaultRegexScript() {
    return {
        id: uuidv4(),
        scriptName: '',
        findRegex: '',
        replaceString: '',
        trimStrings: [],
        placement: [AGENT_REGEX_PLACEMENT.AI_OUTPUT],
        disabled: false,
        markdownOnly: true,
        promptOnly: false,
        runOnEdit: true,
        substituteRegex: AGENT_REGEX_SUBSTITUTE.NONE,
        minDepth: null,
        maxDepth: null,
    };
}

/**
 * Normalizes a regex script payload from templates, disk, or editor state.
 * @param {Partial<import('../../char-data.js').RegexScriptData>} rawScript
 * @returns {import('../../char-data.js').RegexScriptData}
 */
export function normalizeRegexScript(rawScript = {}) {
    if (!rawScript || typeof rawScript !== 'object') {
        rawScript = {};
    }
    const defaults = createDefaultRegexScript();
    const placement = Array.isArray(rawScript.placement)
        ? rawScript.placement
            .map(value => Number(value))
            .filter(value => VALID_REGEX_PLACEMENTS.has(value))
        : defaults.placement;

    return {
        ...defaults,
        ...rawScript,
        id: typeof rawScript.id === 'string' && rawScript.id.trim() ? rawScript.id.trim() : defaults.id,
        scriptName: typeof rawScript.scriptName === 'string' ? rawScript.scriptName.trim() : defaults.scriptName,
        findRegex: typeof rawScript.findRegex === 'string' ? rawScript.findRegex : defaults.findRegex,
        replaceString: typeof rawScript.replaceString === 'string' ? rawScript.replaceString : defaults.replaceString,
        trimStrings: Array.isArray(rawScript.trimStrings)
            ? rawScript.trimStrings.map(value => String(value ?? '')).filter(Boolean)
            : defaults.trimStrings,
        placement: placement.length > 0 ? [...new Set(placement)] : defaults.placement,
        disabled: Boolean(rawScript.disabled),
        markdownOnly: rawScript.markdownOnly === undefined ? defaults.markdownOnly : Boolean(rawScript.markdownOnly),
        promptOnly: Boolean(rawScript.promptOnly),
        runOnEdit: rawScript.runOnEdit === undefined ? defaults.runOnEdit : Boolean(rawScript.runOnEdit),
        substituteRegex: Number.isFinite(Number(rawScript.substituteRegex))
            ? Number(rawScript.substituteRegex)
            : defaults.substituteRegex,
        minDepth: normalizeNullableDepth(rawScript.minDepth, { allowNegativeOne: true }),
        maxDepth: normalizeNullableDepth(rawScript.maxDepth),
    };
}

function shouldApplyScript(script, placement, { isMarkdown = false, isPrompt = false, isEdit = false, depth } = {}) {
    if (script.disabled || !script.findRegex || !Array.isArray(script.placement) || !script.placement.includes(placement)) {
        return false;
    }

    const supportsCurrentMode =
        (script.markdownOnly && isMarkdown) ||
        (script.promptOnly && isPrompt) ||
        (!script.markdownOnly && !script.promptOnly && !isMarkdown && !isPrompt);

    if (!supportsCurrentMode) {
        return false;
    }

    if (isEdit && !script.runOnEdit) {
        return false;
    }

    if (typeof depth === 'number') {
        if (script.minDepth !== null && depth < script.minDepth) {
            return false;
        }

        if (script.maxDepth !== null && depth > script.maxDepth) {
            return false;
        }
    }

    return true;
}

function filterTrimStrings(rawString, trimStrings, {
    characterOverride,
    substituteParamsFn = value => value,
} = {}) {
    let filtered = rawString;

    for (const trimString of trimStrings) {
        const resolvedTrim = substituteParamsFn(trimString, { name2Override: characterOverride });
        filtered = filtered.replaceAll(resolvedTrim, '');
    }

    return filtered;
}

/**
 * Applies a single ST-style regex script to a string.
 * @param {import('../../char-data.js').RegexScriptData} script
 * @param {string} rawString
 * @param {object} [options]
 * @param {string} [options.characterOverride]
 * @param {(value: string, params?: object, sanitizer?: (value: string) => string) => string} [options.substituteParamsExtendedFn]
 * @param {(value: string, params?: object) => string} [options.substituteParamsFn]
 * @param {RegexDisplayProjection} [options.displayProjection]
 * @returns {string}
 */
export function applyRegexScript(script, rawString, {
    characterOverride,
    substituteParamsExtendedFn = value => value,
    substituteParamsFn = value => value,
    displayProjection,
} = {}) {
    if (!script || typeof rawString !== 'string' || !rawString || !script.findRegex) {
        return rawString;
    }

    /* The message's own speaker must win over the globally selected character in every macro pass. */
    const macroOptions = characterOverride ? { name2Override: characterOverride } : {};
    const regexString = (() => {
        switch (Number(script.substituteRegex)) {
            case AGENT_REGEX_SUBSTITUTE.NONE:
                return script.findRegex;
            case AGENT_REGEX_SUBSTITUTE.RAW:
                return characterOverride
                    ? substituteParamsFn(script.findRegex, macroOptions)
                    : substituteParamsExtendedFn(script.findRegex);
            case AGENT_REGEX_SUBSTITUTE.ESCAPED:
                return characterOverride
                    ? substituteParamsFn(script.findRegex, { ...macroOptions, postProcessFn: sanitizeRegexMacro })
                    : substituteParamsExtendedFn(script.findRegex, {}, sanitizeRegexMacro);
            default:
                return script.findRegex;
        }
    })();

    const compiled = getCompiledRegex(regexString);
    if (!compiled) {
        return rawString;
    }

    const render = (args, getCapture = (_, value) => value) => {
        const [match] = args;
        /* Trailing callback arguments are offset, source string and (optionally) named groups; only the leading entries are captures. */
        const namedGroups = args[args.length - 1] && typeof args[args.length - 1] === 'object' ? args[args.length - 1] : null;
        const captureCount = args.length - 3 - (namedGroups ? 1 : 0);
        const replacementTemplate = preserveRelationshipQuotePair(script.replaceString, match, args[17]);
        const replaceString = displayProjection?.markReplacement(replacementTemplate) ?? replacementTemplate;
        const interpolated = replaceString.replaceAll(/{{match}}|\$(\d+)|\$<([^>]+)>/gi, (_, groupIndex, groupName) => {
            let replacement;
            if (groupName === undefined) {
                /* {{match}} sets neither capture and means group 0. */
                const index = Number(groupIndex ?? 0);
                replacement = index <= captureCount ? args[index] : undefined;
            } else {
                replacement = namedGroups?.[groupName];
            }

            if (typeof replacement !== 'string' || !replacement) {
                return '';
            }

            const trimmed = filterTrimStrings(replacement, script.trimStrings, {
                characterOverride,
                substituteParamsFn,
            });
            return trimmed === replacement ? getCapture(groupName ?? Number(groupIndex ?? 0), trimmed) : trimmed;
        });

        return substituteParamsFn(interpolated, macroOptions);
    };
    return displayProjection
        ? displayProjection.replace(rawString, compiled, render)
        : replaceWithRegex(rawString, compiled, (...args) => render(args));
}

/**
 * Applies a list of regex scripts in order.
 * @param {string} rawString
 * @param {Partial<import('../../char-data.js').RegexScriptData>[]} scripts
 * @param {number} placement
 * @param {object} [options]
 * @param {string} [options.characterOverride]
 * @param {boolean} [options.isMarkdown]
 * @param {boolean} [options.isPrompt]
 * @param {boolean} [options.isEdit]
 * @param {number} [options.depth]
 * @param {(value: string, params?: object, sanitizer?: (value: string) => string) => string} [options.substituteParamsExtendedFn]
 * @param {(value: string, params?: object) => string} [options.substituteParamsFn]
 * @param {(value: string, id: string) => string} [options.localizeDisplay] Interface labels for Markdown display only.
 * @returns {string}
 */
export function applyRegexScriptList(rawString, scripts, placement, options = {}) {
    if (typeof rawString !== 'string' || !rawString || !Array.isArray(scripts) || placement === undefined) {
        return rawString;
    }

    let output = rawString;
    const displayProjection = options.isMarkdown && !options.isPrompt && options.localizeDisplay
        ? new RegexDisplayProjection(options.localizeDisplay)
        : null;
    const renderOptions = displayProjection ? { ...options, displayProjection } : options;

    for (const rawScript of scripts) {
        const script = normalizeRegexScript(rawScript);
        if (!shouldApplyScript(script, placement, options)) {
            continue;
        }

        output = applyRegexScript(displayProjection?.prepare(script) ?? script, output, renderOptions);
    }

    return displayProjection ? displayProjection.finish(output) : output;
}
