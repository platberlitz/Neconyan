const NAME_LENGTH = 200;

/**
 * Says what a request is for, so the server can count the reply under the right name.
 * Header values must be ASCII, so the label travels as base64 of UTF-8 JSON.
 * @param {{ feature?: string, preset?: string }} [label]
 * @returns {Record<string, string>} Headers to add to the request
 */
export function usageHeaders({ feature = '', preset = '' } = {}) {
    try {
        const label = { feature: String(feature ?? '').slice(0, NAME_LENGTH), preset: String(preset ?? '').slice(0, NAME_LENGTH) };
        const bytes = new TextEncoder().encode(JSON.stringify(label));
        return { 'x-neconyan-usage': btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join('')) };
    } catch {
        return {};
    }
}
