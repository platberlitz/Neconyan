// Shared by the browser tool (Roleplay replies made in this browser) and the
// server tool (server Roleplay replies and Conversation), so both offer the
// model the same name, wording and schema. Keep this file free of imports.

export const QIG_FUNCTION_TOOL_NAME = 'generate_image';
export const QIG_FUNCTION_TOOL_DISPLAY_NAME = 'Generate image';
export const QIG_FUNCTION_TOOL_PROMPT_LIMIT = 2000;

export const QIG_FUNCTION_TOOL_DESCRIPTION = 'Generate a picture with Quick Image Gen and send it in the chat. '
    + 'Call it when the user asks to see something, or when a picture of the current scene, a character or an object clearly adds to the reply. '
    + 'Describe only what the picture shows; the image settings already handle the art style. '
    + 'Call it at most once per reply, then continue the reply as normal.';

export const QIG_FUNCTION_TOOL_PARAMETERS = Object.freeze({
    type: 'object',
    required: ['prompt'],
    properties: {
        prompt: {
            type: 'string',
            description: 'What the picture shows: subject, appearance, clothing, pose, setting, lighting and mood, in plain words or comma-separated tags.',
        },
    },
    additionalProperties: false,
});

/** Whether the saved Quick Image Gen settings let the model call the tool. */
export function isQigFunctionToolEnabled(settings) {
    return Boolean(settings && typeof settings === 'object' && settings.functionTool === true);
}

/**
 * Reads the model's tool arguments and returns a usable prompt.
 * @param {unknown} args Parsed arguments or the raw JSON string.
 * @returns {string}
 */
export function readQigFunctionToolPrompt(args) {
    let value = args;
    if (typeof value === 'string') {
        try {
            value = JSON.parse(value);
        } catch {
            value = { prompt: value };
        }
    }
    const prompt = typeof value?.prompt === 'string' ? value.prompt.replace(/\s+/g, ' ').trim() : '';
    if (!prompt) throw new Error('The generate_image tool needs a prompt describing the picture.');
    return prompt.slice(0, QIG_FUNCTION_TOOL_PROMPT_LIMIT);
}

/** The tool result the model reads after a picture was sent. */
export function qigFunctionToolResult({ prompt = '', count = 1 } = {}) {
    const sent = count > 1 ? `${count} pictures are` : 'The picture is';
    return `${sent} now shown in the chat with this reply. Continue the reply in character and let the picture speak for itself.${prompt ? ` Image prompt used: ${prompt}` : ''}`;
}

export const QIG_FUNCTION_TOOL_CANCELLED = 'Image generation was cancelled. Continue the reply without a picture.';

/** The tool result the model reads when no picture could be made. */
export function qigFunctionToolFailure(message = '') {
    const reason = String(message || '').replace(/\s+/g, ' ').trim().slice(0, 300);
    return `The picture could not be generated${reason ? ` (${reason})` : ''}. Continue the reply without a picture.`;
}

/**
 * Turns a saved server tool result into the text the model reads.
 * @param {{ status?: string, prompt?: string, images?: unknown[], message?: string }} result
 * @returns {string}
 */
export function qigFunctionToolResultText(result) {
    if (result?.status === 'success') return qigFunctionToolResult({ prompt: result.prompt, count: result.images?.length || 1 });
    if (result?.status === 'cancelled') return QIG_FUNCTION_TOOL_CANCELLED;
    return qigFunctionToolFailure(result?.message);
}
