// Miso's preset guide: fixed answers for the New preset dialog. This module never
// loads a model, reads a chat or writes a setting.

const choice = (id, label, value) => Object.freeze({ id, label, value });

/** A label that other places use with another meaning has its own key, so it is a function of the translator. */
export const presetGuideLabel = (label, translate) => typeof label === 'function' ? label(translate) : translate(label);

export const PRESET_GUIDE_QUESTIONS = Object.freeze([
    Object.freeze({
        id: 'purpose',
        label: 'What is it for?',
        initial: 'roleplay',
        choices: Object.freeze([
            // Null keeps the built-in Main Prompt.
            choice('roleplay', 'Roleplay', null),
            choice('story', 'Story writing', 'Continue the story as its narrator. Write {{char}} and the world around {{user}} in vivid prose, and leave {{user}}\'s own words and choices to them.'),
            choice('chat', 'Everyday chat', 'You are {{char}}, chatting with {{user}}. Answer clearly and helpfully, and keep to what was asked.'),
        ]),
    }),
    Object.freeze({
        id: 'length',
        label: 'How long should replies be?',
        initial: 'medium',
        choices: Object.freeze([
            choice('short', translate => translate('Short', 'scoped.miso_preset.short'), 250),
            choice('medium', 'Medium', 500),
            choice('long', translate => translate('Long', 'scoped.miso_preset.long'), 900),
        ]),
    }),
    Object.freeze({
        id: 'tone',
        label: 'How adventurous should the writing be?',
        initial: 'balanced',
        choices: Object.freeze([
            choice('steady', translate => translate('Steady', 'scoped.miso_preset.steady'), 0.7),
            choice('balanced', 'Balanced', 1),
            choice('playful', translate => translate('Playful', 'scoped.miso_preset.playful'), 1.15),
        ]),
    }),
]);

function pickChoice(questionId, answers) {
    const question = PRESET_GUIDE_QUESTIONS.find(item => item.id === questionId);
    return question.choices.find(item => item.id === answers?.[questionId])
        ?? question.choices.find(item => item.id === question.initial);
}

/**
 * Lists the answers the guide opens with.
 * @returns {Record<string, string>} Choice id by question id
 */
export function createDefaultPresetAnswers() {
    return Object.fromEntries(PRESET_GUIDE_QUESTIONS.map(question => [question.id, question.initial]));
}

/**
 * Turns the answers into starting values. Missing or unknown answers use the defaults.
 * @param {Record<string, string>} [answers] Choice id by question id
 * @returns {{mainPrompt: string|null, maxTokens: number, temperature: number}} Starting values
 */
export function recommendPresetStart(answers = {}) {
    return {
        mainPrompt: pickChoice('purpose', answers).value,
        maxTokens: pickChoice('length', answers).value,
        temperature: pickChoice('tone', answers).value,
    };
}

/**
 * Describes the starting values for the summary line.
 * @param {Record<string, string>} [answers] Choice id by question id
 * @returns {{purpose: string, maxTokens: string, temperature: string}} Summary parts
 */
export function describePresetStart(answers = {}) {
    const { maxTokens, temperature } = recommendPresetStart(answers);
    return {
        purpose: pickChoice('purpose', answers).label,
        maxTokens: String(maxTokens),
        temperature: Number.isInteger(temperature) ? temperature.toFixed(1) : String(temperature),
    };
}
