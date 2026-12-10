import { formatLocaleSlots } from './localization-format.js';
import { uiText } from './ui-text.js';

/** Reads a fetch response without trusting it to be JSON: proxies and body-size limits answer with HTML or plain text. */
export const PAYLOAD_TOO_LARGE_MESSAGE = 'This request is too large for the server. Make it smaller and try again.';

export async function readJsonResponse(response) {
    if (typeof response?.text !== 'function') {
        // Response-like objects from wrappers may only offer json().
        try {
            return { data: await response.json(), readable: true };
        } catch {
            return { data: null, readable: false };
        }
    }
    // Lost connections and cancellations keep their own errors; only the parse is forgiven.
    const text = await response.text();
    if (!text.trim()) return { data: null, readable: false };
    try {
        return { data: JSON.parse(text), readable: true };
    } catch {
        return { data: null, readable: false };
    }
}

export function responseErrorMessage(response, data, fallback = 'The request could not finish.') {
    const status = Number(response?.status) || 0;
    const detail = data && typeof data === 'object' ? data.message ?? data.error?.message ?? data.error : null;
    if (typeof detail === 'string' && detail.trim()) return detail.trim();
    if (status === 413) return PAYLOAD_TOO_LARGE_MESSAGE;
    return status && !response.ok ? formatLocaleSlots(uiText('${0} The server answered with HTTP ${1}.'), fallback, status) : fallback;
}

/** Like response.json(), but a body that is not JSON becomes a plain error that keeps the HTTP status. */
export async function parseJsonResponse(response, fallback = 'The server answered in a form that could not be read.') {
    const { data, readable } = await readJsonResponse(response);
    if (readable) return data;
    const status = Number(response?.status) || 0;
    throw Object.assign(new Error(responseErrorMessage(response, null, fallback)), { status, code: status === 413 ? 'PAYLOAD_TOO_LARGE' : 'UNREADABLE_RESPONSE' });
}
