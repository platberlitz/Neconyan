import { getRequestHeaders } from '../../script.js';
import { setLitterboxPolicy } from '../litterbox-policy.js';
import { formatLocaleSlots } from '../localization-format.js';
import { uiText } from '../ui-text.js';
import { getCurrentUserHandle } from '../user.js';

const headers = () => ({ ...getRequestHeaders(), 'X-Neconyan-Account': getCurrentUserHandle() });

async function send(route, body) {
    const response = await fetch(`/api/litterbox${route}`, { method: 'POST', headers: headers(), body: JSON.stringify(body) });
    if (response.ok) return response;
    const answer = await response.json().catch(() => ({}));
    throw Object.assign(new Error(answer.error || formatLocaleSlots(uiText('The Litterbox answered with ${0}.'), response.status)), { status: response.status, code: answer.code ?? null, owner: answer.owner ?? null });
}

/** Refusals arrive as errors with the server's `code`, and `owner` when another item has to come back first. */
export async function litterboxRequest(route, body = {}) {
    return (await send(route, body)).json();
}

export async function listLitterbox(options = {}) {
    const list = await litterboxRequest('/list', options);
    setLitterboxPolicy({ enabled: list.enabled, retentionDays: list.settings.retentionDays });
    return list;
}

export async function loadLitterboxPolicy() {
    setLitterboxPolicy(await litterboxRequest('/settings/get'));
}

export async function saveLitterboxTimer(retentionDays, confirmed = false) {
    const answer = await litterboxRequest('/settings/save', { retentionDays, confirmed });
    if (answer.ok) setLitterboxPolicy(answer);
    return answer;
}

export async function downloadLitterboxItem({ id, label }) {
    const blob = await (await send('/download', { id })).blob();
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `${label || 'litterbox-item'}.zip`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}
