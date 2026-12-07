/**
 * One-request sampling temperature. The rule matches the server's
 * (`normalizeBindingTemperature` in src/generation/profiles.js and `rawTemperature`
 * in src/operations/raw-generation.js): a finite number from 0 to 2, never saved
 * into a preset, a profile or the settings.
 */

/** The highest temperature a single request may ask for. */
export const MAX_REQUEST_TEMPERATURE = 2;

/** Main APIs whose browser and server request builders read a request-local temperature. */
export const REQUEST_TEMPERATURE_APIS = Object.freeze(['openai', 'textgenerationwebui']);

/** A temperature the server would accept, or null for anything else (including absent). */
export function normalizeRequestTemperature(value) {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_REQUEST_TEMPERATURE ? value : null;
}

/** Whether the active connection of `api` takes a one-request temperature without a saved profile. */
export function activeConnectionTakesTemperature(api) {
    return REQUEST_TEMPERATURE_APIS.includes(api);
}

/**
 * A copy of a Text Completion request body carrying `temperature`, or the body itself when
 * the API or value does not take one. Chat Completion reads it in `sendOpenAIRequest` instead.
 */
export function withRequestTemperature(api, data, temperature) {
    const value = normalizeRequestTemperature(temperature);
    return value !== null && api === 'textgenerationwebui' && data && typeof data === 'object' ? { ...data, temperature: value } : data;
}

/**
 * The temperature one Generate call really sends, or null when it keeps the saved one.
 * A server workflow reads it for a Story passage or Story swipe
 * (`storyConnectionFields`); the browser path reads it on the active Chat or Text
 * Completion connection.
 * @param {string} api The main API
 * @param {unknown} temperature The requested temperature
 * @param {{ name?: string|null, connectionProfileId?: string|null }|null} [native] The server workflow, when one owns the call
 * @returns {number|null}
 */
export function appliedRequestTemperature(api, temperature, native = null) {
    const value = normalizeRequestTemperature(temperature);
    if (value === null) return null;
    if (native) {
        const profile = typeof native.connectionProfileId === 'string' ? native.connectionProfileId.trim() : '';
        return ['story.passage', 'story.swipe'].includes(native.name) && (profile || activeConnectionTakesTemperature(api)) ? value : null;
    }
    return activeConnectionTakesTemperature(api) ? value : null;
}
