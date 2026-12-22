// Which address a Custom connection's saved key and extra headers belong to.
// Kept import-free: the browser and the server's own model-list read share this rule.
//
// The marker (oai_settings.custom_credentials_origin) is empty while they belong to the saved address, which is
// the normal case and what older settings mean. It holds their old origin once a different address is entered.

const NO_PAIRED_ORIGIN = 'none';

function httpOrigin(url) {
    try {
        const parsed = new URL(String(url ?? '').trim());
        return ['http:', 'https:'].includes(parsed.protocol) && parsed.hostname ? parsed.origin : '';
    } catch {
        return '';
    }
}

/**
 * The marker to store when a different address is entered without pressing Connect.
 * @param {string} marker
 * @param {string} previousUrl
 * @param {string} nextUrl
 * @returns {string}
 */
export function nextCustomCredentialsOrigin(marker, previousUrl, nextUrl) {
    const paired = String(marker ?? '') || httpOrigin(previousUrl) || NO_PAIRED_ORIGIN;
    return httpOrigin(nextUrl) === paired ? '' : paired;
}

/**
 * Whether automatic model-list reads must go out without the saved key and extra headers.
 * @param {{ custom_url?: string, custom_credentials_origin?: string } | null | undefined} settings
 * @returns {boolean}
 */
export function customCredentialsWithheld(settings) {
    const marker = String(settings?.custom_credentials_origin ?? '');
    return Boolean(marker) && httpOrigin(settings?.custom_url) !== marker;
}
