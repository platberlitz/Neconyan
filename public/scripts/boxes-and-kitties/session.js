const POLL_MS = 1500;
const RECONNECT_MS = Object.freeze([600, 1400, 3000, 5000]);
const STORY_EVENTS = Object.freeze([
    'story-start', 'beat-start', 'story-chunk', 'beat-delta', 'beat-end', 'beat-replace', 'story-reset', 'story-snapshot', 'story-prop',
]);

export function followCampaign(api, id, handlers = {}) {
    const { onView, onSealed, onRemoved, onProgress, onRouteNotice, onStoryEvent, onArtProgress } = handlers;
    let closed = false;
    let source = null;
    let timer = 0;
    let reconnectTimer = 0;
    let attempt = 0;
    let lastCursor = 0;
    let lastSeq = -1;
    let gen = 0;

    const noteCursor = e => {
        const n = Number(e?.lastEventId);
        if (Number.isInteger(n) && n > lastCursor) lastCursor = n;
    };
    const deliver = (view, g = gen) => {
        if (closed || g !== gen || !view?.state || view.state.seq < lastSeq) return;
        lastSeq = view.state.seq;
        onProgress?.(view.storyteller?.progress || null);
        onView?.(view);
        if (view.state.status === 'archived') onSealed?.(view);
    };
    const schedule = () => {
        if (!closed && !timer) timer = setTimeout(poll, POLL_MS);
    };
    const scheduleReconnect = () => {
        if (closed || reconnectTimer || typeof EventSource !== 'function') return;
        const delay = RECONNECT_MS[Math.min(attempt, RECONNECT_MS.length - 1)];
        attempt += 1;
        reconnectTimer = setTimeout(() => { reconnectTimer = 0; listen(); }, delay);
    };
    async function poll() {
        timer = 0;
        if (closed) return;
        let view = null;
        const g = ++gen;
        try {
            view = await api.campaign(id);
            deliver(view, g);
        } catch (err) {
            if (err?.code === 'campaign_sealed') { onSealed?.(null); return; }
            if (err?.code === 'campaign_removed' || err?.status === 410) { onRemoved?.(id); return; }
        }
        if (!view || isWaiting(view)) schedule();
    }
    function listen() {
        if (closed) return;
        if (typeof EventSource !== 'function') { schedule(); return; }
        try { source = new EventSource(api.streamUrl(id, lastCursor > 0 ? lastCursor : null)); } catch { schedule(); return; }
        const onJson = (name, fn) => source.addEventListener(name, e => {
            noteCursor(e);
            if (closed) return;
            try { fn(JSON.parse(e.data)); } catch { /* ignore broken frame */ }
        });
        source.addEventListener('open', () => { attempt = 0; });
        onJson('state', d => { attempt = 0; deliver(d?.view, ++gen); });
        onJson('progress', d => onProgress?.(d?.progress || null));
        onJson('route-notice', d => onRouteNotice?.(d?.notice || null));
        onJson('art-progress', d => onArtProgress?.(d));
        for (const name of STORY_EVENTS) onJson(name, d => onStoryEvent?.(d));
        source.addEventListener('sealed', e => { noteCursor(e); if (!closed) onSealed?.(null); });
        source.addEventListener('removed', e => {
            noteCursor(e);
            if (closed) return;
            closed = true;
            source?.close();
            source = null;
            onRemoved?.(id);
        });
        source.addEventListener('error', () => {
            source?.close();
            source = null;
            schedule();
            scheduleReconnect();
        });
    }

    listen();
    return Object.freeze({
        poke() { schedule(); },
        close() {
            closed = true;
            source?.close();
            source = null;
            if (timer) clearTimeout(timer);
            if (reconnectTimer) clearTimeout(reconnectTimer);
            timer = 0;
            reconnectTimer = 0;
        },
    });
}

export function isWaiting(view) {
    const phase = view?.state?.phase;
    return phase === 'narrating' || phase === 'rerolling' || view?.state?.status === 'ending'
        || Boolean(view?.storyteller?.openingPending);
}
