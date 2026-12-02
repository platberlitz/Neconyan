/** AbortSignal.any arrived in Safari 17.4, so older iPhones combine the signals by hand. */
export function anyAbortSignal(signals, { any = AbortSignal.any } = {}) {
    const list = signals.filter(Boolean);
    if (list.length === 1) return list[0];
    if (typeof any === 'function') return any.call(AbortSignal, list);
    const controller = new AbortController();
    for (const signal of list) {
        if (signal.aborted) {
            controller.abort(signal.reason);
            break;
        }
        signal.addEventListener('abort', () => controller.abort(signal.reason), { once: true, signal: controller.signal });
    }
    return controller.signal;
}
