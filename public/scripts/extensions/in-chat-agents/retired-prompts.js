import { getStringHash } from '../../macro-primitives.js';

/**
 * Fingerprints of bundled prompts that a later release rewrote. A saved agent whose prompt
 * still matches one exactly was never edited, so it can take the current wording even when
 * the agent is locked against template refreshes.
 */
const RETIRED_BUNDLED_PROMPTS = Object.freeze([
    // Director's Commentary before it became a neutral, sceptical critic.
    Object.freeze({ templateId: 'tpl-directors-commentary-companion', hash: 8744971503937750, length: 823 }),
    // Continuity Companion before it was told what the Continuity Corrector fixed.
    Object.freeze({ templateId: 'tpl-continuity-companion', hash: 956974946916292, length: 345 }),
    // Continuity Corrector before it read the Continuity Companion's notes.
    Object.freeze({ templateId: 'tpl-continuity-corrector', hash: 4999155226325119, length: 4491 }),
    // Chatroom v3 before a board post's comment line stayed inside its post.
    Object.freeze({ templateId: 'tpl-chatroom-companion', hash: 1530291194946798, length: 7836 }),
    // Chatroom v3 monolithic prompt before per-site prompts moved out of the base prompt.
    Object.freeze({ templateId: 'tpl-chatroom-companion', hash: 7577437788844652, length: 8193 }),
]);

/**
 * Whether a saved prompt is an unedited copy of a retired bundled prompt for the template.
 * @param {string} templateId Template the agent was created from.
 * @param {unknown} prompt Saved prompt text.
 * @returns {boolean}
 */
export function isRetiredBundledPrompt(templateId, prompt) {
    const text = String(prompt ?? '');
    return RETIRED_BUNDLED_PROMPTS.some(entry => entry.templateId === templateId
        && entry.length === text.length
        && entry.hash === getStringHash(text));
}
