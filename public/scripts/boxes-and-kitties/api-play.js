import { isCampaignId } from './shared/ids.js';

function path(id, tail) {
    if (!isCampaignId(id)) throw new Error('Bad campaign id.');
    return `/campaigns/${id}/${tail}`;
}

let sent = 0;

export function requestId() {
    sent += 1;
    return globalThis.crypto?.randomUUID?.() || `r${Date.now().toString(36)}-${sent}`;
}

export const item = (api, id, body) => api.call('POST', path(id, 'item'), body);
export const hint = (api, id, body) => api.call('POST', path(id, 'hint'), body);
export const present = (api, id, body) => api.call('POST', path(id, 'present'), body);
export const adventureOn = (api, id, body) => api.call('POST', path(id, 'adventure'), body);
export const trade = (api, id, body) => api.call('POST', path(id, 'trade'), body);
export const tradingOn = (api, id, body) => api.call('POST', path(id, 'trading'), body);
