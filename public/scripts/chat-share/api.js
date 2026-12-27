import { getRequestHeaders } from '../../script.js';

async function post(route, body = {}) {
    const response = await fetch(`/api/shares/${route}`, { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(body) });
    const answer = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(answer.error || `Shares answered ${response.status}`), { status: response.status, shown: !!answer.error });
    return answer;
}

export const listShares = async () => (await post('list')).shares;
export const createShare = async share => (await post('create', share)).share;
export const cancelShare = async id => (await post('cancel', { id })).shares;
