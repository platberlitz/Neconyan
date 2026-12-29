import { getRequestHeaders } from '../../../script.js';
import { uiText } from '../../ui-text.js';

async function request(url, options) {
    const response = await fetch(url, { headers: getRequestHeaders(), cache: 'no-cache', ...options });
    const result = await response.json().catch(() => null);
    if (!response.ok) {
        const error = new Error(result?.error || uiText('The server did not answer. Check your connection and try again.'));
        error.code = result?.code;
        error.status = response.status;
        throw error;
    }
    return result;
}

export const drawSprites = body => request('/api/sprites/draw', { method: 'POST', body: JSON.stringify(body) });
export const listDrawJobs = (name, signal) => request(`/api/sprites/draw/jobs?name=${encodeURIComponent(name)}`, { signal });
export const controlDrawJobs = body => request('/api/sprites/draw/control', { method: 'POST', body: JSON.stringify(body) });
export const previewLibrary = body => request('/api/sprites/library/preview', { method: 'POST', body: JSON.stringify(body) });
export const copyLibrary = body => request('/api/sprites/library/copy', { method: 'POST', body: JSON.stringify(body) });
