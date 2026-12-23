// Shared by the browser and the server, so this file stays free of imports and DOM access.

export const CUSTOM_API_FORMATS = Object.freeze({
    CHAT: 'chat',
    RESPONSES: 'responses',
    CLAUDE: 'claude',
    GEMINI: 'gemini',
});

const PROTOCOL_SOURCES = Object.freeze({
    [CUSTOM_API_FORMATS.RESPONSES]: 'openai_responses',
    [CUSTOM_API_FORMATS.CLAUDE]: 'claude',
    [CUSTOM_API_FORMATS.GEMINI]: 'makersuite',
});

/**
 * @param {unknown} value Saved or requested API format
 * @returns {string} A known format; anything else reads as Chat Completions
 */
export function normalizeCustomApiFormat(value) {
    const format = String(value ?? '').trim().toLowerCase();
    return Object.values(CUSTOM_API_FORMATS).includes(format) ? format : CUSTOM_API_FORMATS.CHAT;
}

/**
 * The source whose request and reply shapes a connection uses. Custom keeps its own identity for
 * settings, keys and saved messages; only the wire format follows the chosen API format.
 * @param {string} source Chat completion source
 * @param {unknown} customApiFormat Saved Custom API format
 * @returns {string} Source name to use when building requests or reading replies
 */
export function resolveChatProtocolSource(source, customApiFormat) {
    if (source !== 'custom') {
        return source;
    }
    return PROTOCOL_SOURCES[normalizeCustomApiFormat(customApiFormat)] ?? 'custom';
}

/**
 * @param {{chat_completion_source?: string, custom_api_format?: unknown}} settings Chat settings or a request body
 * @returns {string} Source name to use when building requests or reading replies
 */
export function getChatProtocolSource(settings) {
    return resolveChatProtocolSource(String(settings?.chat_completion_source ?? ''), settings?.custom_api_format);
}
