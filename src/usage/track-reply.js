import { createUsageReader } from './reply-usage.js';
import { recordReply } from './store.js';

export const USAGE_HEADER = 'x-neconyan-usage';

/** What the browser says the reply is for: base64 of a small JSON object, as header values must be ASCII. */
function headerLabel(request) {
    const value = request.headers?.[USAGE_HEADER];
    if (typeof value !== 'string' || value.length > 4096) return null;
    try {
        const label = JSON.parse(Buffer.from(value, 'base64').toString('utf8'));
        return label && typeof label === 'object' ? label : null;
    } catch {
        return null;
    }
}

/**
 * Counts one reply as it is sent: tokens, time and what it was for. The reply itself is passed on untouched.
 * @param {object} request
 * @param {object} response An Express response, or the stand-in that server jobs use
 * @param {{ provider?: string, model?: string }} source
 * @param {typeof recordReply} [record]
 */
export function trackReplyUsage(request, response, { provider, model }, record = recordReply) {
    const directories = request.user?.directories;
    if (!directories?.root) return;

    const label = request.usageLabel ?? headerLabel(request);
    const reader = createUsageReader();
    const startedAt = Date.now();
    let firstAt = 0;
    let depth = 0;
    let settled = false;

    const settle = () => {
        if (settled) return;
        settled = true;
        const usage = reader.finish();
        if (response.statusCode >= 400 || (reader.failed && !usage)) return;
        void record(directories, {
            feature: label?.feature,
            preset: label?.preset,
            provider,
            model,
            usage,
            time: Date.now() - startedAt,
            wait: firstAt ? firstAt - startedAt : 0,
        });
    };

    const read = chunk => {
        try {
            if (typeof chunk === 'string' || chunk instanceof Uint8Array) reader.push(chunk);
            else if (chunk && typeof chunk === 'object') reader.object(chunk);
            if (!firstAt && reader.started) firstAt = Date.now();
        } catch (error) {
            console.warn('Could not read usage from a reply:', error.message);
        }
    };

    // These methods call one another, so only the outermost call is read.
    for (const method of ['write', 'end', 'send', 'json']) {
        const original = response[method];
        if (typeof original !== 'function') continue;
        response[method] = function (...args) {
            if (!depth && !settled) read(args[0]);
            // The stand-in finishes inside the call, and a finished reply cannot be read again.
            if (method !== 'write') settle();
            depth++;
            try {
                return original.apply(this, args);
            } finally {
                depth--;
            }
        };
    }

    // For converters that replace the provider's own events, which carry the counts.
    response.reportReplyUsage = read;
    // A resumable reply carries on after the page has gone, and ends by itself.
    if (!request.resumableGeneration) response.once?.('close', settle);
}
