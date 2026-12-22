const PROMPT_INLINE_SET_VARIABLE_REGEX = /{{\s*(setvar|setglobalvar)\s*::\s*([^:}]+?)\s*::|{{\s*(setvar|setglobalvar)\s+([^\s}]+)/gi;
const PROMPT_SCOPED_SET_VARIABLE_REGEX = /{{\s*#?\s*(setvar|setglobalvar)\s*::\s*([^:}]+?)\s*}}/gi;

function normalizePromptVariableName(name) {
    return String(name ?? '').trim();
}

function getVariableScopeName(macroName) {
    return String(macroName ?? '').toLowerCase().includes('global') ? 'global' : 'local';
}

function addPromptVariableName(names, macroName, name) {
    const variableName = normalizePromptVariableName(name);

    if (!variableName) {
        return;
    }

    names[getVariableScopeName(macroName)].add(variableName);
}

/**
 * Checks whether prompt content writes a variable with setvar/setglobalvar.
 * @param {string} content Prompt content
 * @returns {boolean} True when the content contains a setvar/setglobalvar macro
 */
export function promptSetsVariables(content) {
    const { local, global } = collectPromptSetVariableNames(content);
    return local.length > 0 || global.length > 0;
}

/**
 * Extracts variable names written by setvar/setglobalvar macros in prompt content.
 * @param {string} content Prompt content
 * @returns {{ local: string[], global: string[] }} Local and global variable names
 */
export function collectPromptSetVariableNames(content) {
    const names = {
        local: new Set(),
        global: new Set(),
    };

    if (typeof content !== 'string') {
        return { local: [], global: [] };
    }

    for (const match of content.matchAll(PROMPT_INLINE_SET_VARIABLE_REGEX)) {
        const macroName = match[1] ?? match[3];
        const name = match[2] ?? match[4];

        addPromptVariableName(names, macroName, name);
    }

    for (const match of content.matchAll(PROMPT_SCOPED_SET_VARIABLE_REGEX)) {
        addPromptVariableName(names, match[1], match[2]);
    }

    return {
        local: [...names.local],
        global: [...names.global],
    };
}

/**
 * Names an edit no longer writes, so their old values can be removed.
 * @param {string} before Prompt content before the change
 * @param {string} after Prompt content after the change
 * @returns {{ local: string[], global: string[] }} Local and global variable names
 */
export function collectStalePromptVariableNames(before, after) {
    const old = collectPromptSetVariableNames(before);
    const current = collectPromptSetVariableNames(after);
    return {
        local: old.local.filter(name => !current.local.includes(name)),
        global: old.global.filter(name => !current.global.includes(name)),
    };
}
