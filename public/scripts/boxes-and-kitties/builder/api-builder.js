// The campaign build routes (plan 3.6), over the mode's own request helper.
// keepalive() is for the page going away: the browser finishes the request
// after the tab has closed, so it carries its own CSRF token.

import { isCampaignId } from '../shared/ids.js';

const BASE = '/api/boxes-and-kitties';
const BUILD_FILE_PATTERN = /^bk\.build-file\/\d+$/;
export const BUILD_FILE_MAX_BYTES = 2 * 1024 * 1024;

let tokenPromise = null;

function token() {
    tokenPromise ||= fetch('/csrf-token', { cache: 'no-store', credentials: 'same-origin' })
        .then(response => (response.ok ? response.json() : null))
        .then(data => String(data?.token || ''))
        .catch(() => '');
    return tokenPromise;
}

export function buildPath(id, suffix = '') {
    if (!isCampaignId(id)) {
        const error = new Error('That build id is not valid.');
        error.status = 400;
        error.code = 'bad_id';
        throw error;
    }
    return `/builds/${id}${suffix}`;
}

export function isBuildFile(raw) {
    return BUILD_FILE_PATTERN.test(String(raw?.schema ?? ''));
}

export function createBuilderApi(api, kind = '') {
    let csrf = '';
    if (typeof fetch === 'function') void token().then(value => { csrf = value; });
    return Object.freeze({
        list: () => api.call('GET', `/builds${kind && `?kind=${kind}`}`),
        create: body => api.call('POST', '/builds', body),
        cardSource: (card, { opening, hash, embedded = true, books = null } = {}) => {
            const query = new URLSearchParams({ card, ...(opening && { opening }), ...(hash && { hash }), ...(!embedded && { embedded: 'false' }) });
            for (const name of books?.length === 0 ? [''] : books ?? []) query.append('books', name);
            return api.call('GET', `/builds/card-source?${query}`);
        },
        fromCard: body => api.call('POST', '/builds/from-card', body),
        source: id => api.call('GET', buildPath(id, '/source')),
        read: id => api.call('GET', buildPath(id)),
        save: (id, body) => api.call('PUT', buildPath(id), body),
        remove: (id, album) => api.call('DELETE', buildPath(id), album ? { album } : undefined),
        duplicate: (id, how = {}) => api.call('POST', buildPath(id, '/copy'), how),
        keep: id => api.call('POST', buildPath(id, '/keep'), {}),
        importFile: raw => api.call('POST', '/builds/import', raw),
        exportUrl: id => `${BASE}${buildPath(id, '/export')}`,
        saveVersion: (id, name = '') => api.call('POST', buildPath(id, '/versions'), name ? { name } : {}),
        castSelection: id => api.castSelection(id),
        keepalive(method, path, body) {
            try {
                void fetch(`${BASE}${path}`, {
                    method,
                    keepalive: true,
                    credentials: 'same-origin',
                    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
                    body: JSON.stringify(body),
                }).catch(() => {});
                return true;
            } catch {
                // Browsers refuse keepalive bodies over 64 KiB; the device copy holds the typing.
                return false;
            }
        },
    });
}
