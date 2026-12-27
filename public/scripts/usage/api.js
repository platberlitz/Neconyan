import { getRequestHeaders } from '../../script.js';

async function post(route) {
    const response = await fetch(`/api/usage/${route}`, { method: 'POST', headers: getRequestHeaders(), body: '{}' });
    const answer = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(answer.error || `Usage request failed (${response.status})`), { status: response.status });
    return answer;
}

/** @returns {Promise<{ rows: object[], damaged: boolean, prices: object }>} */
export const readUsage = () => post('read');
export const clearUsage = () => post('clear');
