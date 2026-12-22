import { deleteGlobalVariable, deleteLocalVariable } from './variables.js';
import { collectPromptSetVariableNames, collectStalePromptVariableNames } from './prompt-variable-names.js';

function deleteVariables({ local, global }) {
    for (const name of local) {
        deleteLocalVariable(name);
    }

    for (const name of global) {
        deleteGlobalVariable(name);
    }
}

/**
 * Deletes local/global variables written by a disabled prompt so stale toggle values
 * (e.g. NSFW Mode, narration, friction) do not persist after the prompt is turned off.
 * @param {string} content Prompt content
 */
export function clearPromptSetVariables(content) {
    deleteVariables(collectPromptSetVariableNames(content));
}

/**
 * Deletes variables an enabled prompt stopped writing, for example after an option was switched off.
 * @param {string} before Prompt content before the change
 * @param {string} after Prompt content after the change
 */
export function clearStalePromptVariables(before, after) {
    deleteVariables(collectStalePromptVariableNames(before, after));
}
