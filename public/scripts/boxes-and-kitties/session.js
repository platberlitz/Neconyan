const POLL_MS = 1500;

/**
 * Follows one campaign: listens to the server stream and falls back to
 * polling while a narration job is pending.
 */
export function followCampaign(api, id, { onView, onSealed, onProgress, onRouteNotice } = {}) {
    let closed = false;
    let source = null;
    let timer = 0;

    function deliver(view) {
        if (closed || !view?.state) return;
        onProgress?.(view.storyteller?.progress || null);
        onView?.(view);
        if (view.state.status === 'archived') onSealed?.(view);
    }

    async function poll() {
        timer = 0;
        if (closed) return;
        let view = null;
        try {
            view = await api.campaign(id);
            deliver(view);
        } catch (error) {
            if (error?.code === 'campaign_sealed') {
                onSealed?.(null);
                return;
            }
        }
        if (!view || isWaiting(view)) schedule();
    }

    function schedule() {
        if (closed || timer) return;
        timer = setTimeout(poll, POLL_MS);
    }

    function listen() {
        if (typeof EventSource !== 'function') {
            schedule();
            return;
        }
        try {
            source = new EventSource(api.streamUrl(id));
        } catch {
            schedule();
            return;
        }
        source.addEventListener('state', event => {
            try {
                deliver(JSON.parse(event.data)?.view);
            } catch {
                /* a broken frame is ignored; the next frame or poll repairs it */
            }
        });
        source.addEventListener('progress', event => {
            if (closed) return;
            try {
                const payload = JSON.parse(event.data);
                onProgress?.(payload?.progress || null);
            } catch {
                /* ignore malformed progress frame */
            }
        });
        source.addEventListener('route-notice', event => {
            if (closed) return;
            try {
                const payload = JSON.parse(event.data);
                onRouteNotice?.(payload?.notice || null);
            } catch {
                /* ignore malformed route notice frame */
            }
        });
        source.addEventListener('sealed', () => {
            if (!closed) onSealed?.(null);
        });
        source.addEventListener('error', () => {
            source?.close();
            source = null;
            schedule();
        });
    }

    listen();

    return Object.freeze({
        poke() {
            schedule();
        },
        close() {
            closed = true;
            source?.close();
            source = null;
            if (timer) clearTimeout(timer);
            timer = 0;
        },
    });
}

export function isWaiting(view) {
    const phase = view?.state?.phase;
    return view?.state?.status === 'ending'
        || phase === 'narrating'
        || phase === 'rerolling'
        || Boolean(view?.storyteller?.openingPending);
}
