import { BkRequestError } from './api.js';
import { onWake } from './session.js';

const SETTLED = new Set(['completed', 'failed', 'interrupted', 'cancelled', 'conflict']);
export const isSettled = ticket => SETTLED.has(ticket?.status);
const ticketPath = (id, suffix = '') => `/generations/${encodeURIComponent(id)}${suffix}`;

// True when the tab woke or the wait stopped, false on time.
const nap = (ms, signal) => new Promise(done => {
    const go = woke => {
        clearTimeout(timer);
        off();
        signal?.removeEventListener('abort', go);
        done(woke !== false);
    };
    const timer = setTimeout(go, ms, false);
    const off = onWake(go);
    signal?.addEventListener('abort', go);
});

// No time cap: the server owns the work and a phone can be away for minutes.
export async function followGeneration(api, ticket, { signal, until } = {}) {
    let current = ticket;
    for (let delay = 0; !isSettled(current) && !until?.(current);) {
        delay = !delay ? 1500 : await nap(delay, signal) ? 1500 : Math.min(delay * 1.5, 5000);
        signal?.throwIfAborted();
        try {
            const next = (await api.call('GET', ticketPath(current.operationId), undefined, signal))?.generation;
            if (next && (next.attempt > current.attempt
                || (next.attempt === current.attempt && next.statusVersion >= current.statusVersion))) current = next;
        } catch (error) {
            signal?.throwIfAborted();
            if (error?.name === 'AbortError') throw error;
            if (error?.status === 404) current = { ...current, status: 'interrupted', reason: 'server_restarted' };
        }
    }
    return current;
}

const stopSignal = () => (typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(10000) : null);
const failedStatus = status => ['failed', 'cancelled', 'interrupted', 'conflict'].includes(status);

// A dropped reply resends the same key; the server answers with its ticket.
export async function submit(api, path, body, aux, stop) {
    const submission = `bk.${Date.now().toString(36)}.${Math.round(performance.now() * 1e3).toString(36)}`;
    const extra = { 'X-BK-Submission': submission };
    if (aux) extra['X-BK-Async'] = '1';
    let data;
    for (let tries = 0; data === undefined; tries += 1) {
        data = await api.call('POST', path, body, stop, extra).catch(async error => {
            if (stop?.aborted) {
                api.call('POST', '/generations/stop-by-submission', { submission }, stopSignal()).catch(() => null);
                throw error;
            }
            if (!(error instanceof TypeError) || tries > 3) throw error;
            await new Promise(done => setTimeout(done, 800 * (tries + 1)));
        });
    }
    if (stop?.aborted) {
        const id = data?.generation?.operationId;
        if (id) api.call('POST', ticketPath(id, '/stop'), {}, stopSignal()).catch(() => null);
        else api.call('POST', '/generations/stop-by-submission', { submission }, stopSignal()).catch(() => null);
        throw stop.reason ?? new DOMException('Aborted', 'AbortError');
    }
    if (!data?.replay && !aux) return data;
    const ticket = await followGeneration(api, data.generation, {
        signal: stop,
        until: next => !aux && !failedStatus(next.status) && (next.campaignId || next.draftId),
    }).catch(error => {
        if (stop?.aborted) api.call('POST', ticketPath(data.generation.operationId, '/stop'), {}, stopSignal()).catch(() => null);
        throw error;
    });
    const accepted = !failedStatus(ticket.status);
    if (accepted && !aux && ticket.campaignId) {
        const campaign = await api.campaign(ticket.campaignId);
        return { ...data, campaignId: ticket.campaignId, campaign, state: campaign.state };
    }
    if (accepted && !aux && ticket.draftId) return { ...data, ...await api.draft(ticket.draftId) };
    if (ticket.status === 'completed') {
        if (aux) return ticket.result;
        if (ticket.gmId) {
            const got = await api.gm(ticket.gmId);
            const copy = got?.copy ?? ticket.result?.copy;
            return { ...data, gm: got?.gm ?? got, ...(copy ? { copy } : {}) };
        }
        return data;
    }
    throw new BkRequestError(409, ticket.reason, ticket.message || 'That did not go through. Try again.', { generation: ticket });
}
