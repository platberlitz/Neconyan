/**
 * Request bodies the JSON parser refuses would otherwise reach Express's HTML
 * error page, which browsers then fail to read as JSON. Safari reports that
 * as 'The string did not match the expected pattern.', so API callers get a
 * small JSON answer they can explain instead.
 */
import { uiText } from '../../public/scripts/ui-text.js';

const BODY_ERRORS = Object.freeze({
    'entity.too.large': { status: 413, code: 'PAYLOAD_TOO_LARGE', error: 'This request is too large for the server. Make it smaller and try again.' },
    'entity.parse.failed': { status: 400, code: 'INVALID_JSON', error: uiText('The server could not read this request. Reload the page and try again.') },
    'entity.verify.failed': { status: 400, code: 'INVALID_JSON', error: uiText('The server could not read this request. Reload the page and try again.') },
    'encoding.unsupported': { status: 415, code: 'UNSUPPORTED_ENCODING', error: 'The server could not read this request encoding.' },
    'charset.unsupported': { status: 415, code: 'UNSUPPORTED_ENCODING', error: 'The server could not read this request encoding.' },
    'request.size.invalid': { status: 400, code: 'INVALID_REQUEST', error: uiText('The request ended before it was complete. Try again.') },
    'request.aborted': { status: 400, code: 'INVALID_REQUEST', error: uiText('The request ended before it was complete. Try again.') },
});

/**
 * @param {unknown} error
 * @returns {{ status: number, code: string, error: string } | null}
 */
export function apiBodyError(error) {
    const type = /** @type {{ type?: unknown }} */ (error ?? {}).type;
    return typeof type === 'string' && Object.hasOwn(BODY_ERRORS, type) ? BODY_ERRORS[type] : null;
}

/**
 * @returns {import('express').ErrorRequestHandler}
 */
export default function apiBodyErrorMiddleware() {
    return (error, request, response, next) => {
        const answer = apiBodyError(error);
        if (!answer || response.headersSent || !String(request.path || '').startsWith('/api/')) {
            return next(error);
        }
        response.set({ 'Cache-Control': 'no-store' });
        return response.status(answer.status).json({ error: answer.error, message: answer.error, code: answer.code });
    };
}
