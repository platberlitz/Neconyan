/**
 * The Agents progress toast: one compact card per run that shows every Agent as a chip,
 * a progress bar and the Combining step, then says Done and closes itself.
 *
 * Kept free of app imports so runner suites that mock core modules can load it.
 */

export const AGENT_PROGRESS_TOAST_CLASS = 'ica--progress-toast';
export const AGENT_PROGRESS_DONE_HOLD_MS = 1200;
export const AGENT_PROGRESS_FAILED_HOLD_MS = 4000;

const STATUS_META = Object.freeze({
    pending: { glyph: '·', label: 'Waiting', settled: false },
    running: { glyph: '·', label: 'Running', settled: false },
    changed: { glyph: '✓', label: 'Changed', settled: true },
    done: { glyph: '✓', label: 'Done', settled: true },
    unchanged: { glyph: '–', label: 'No changes', settled: true },
    skipped: { glyph: '–', label: 'Skipped', settled: true },
    warning: { glyph: '!', label: 'Needs a look', settled: true },
    error: { glyph: '!', label: 'Failed', settled: true },
    cancelled: { glyph: '■', label: 'Stopped', settled: true },
});

const PHASE_LABELS = Object.freeze({
    running: '',
    combining: 'Combining',
    done: 'Done',
    failed: 'Failed',
    stopped: 'Stopped',
});

const toasts = new Map();
let translateText = text => text;

/**
 * Lets the extension pass its translator in without this module importing i18n.
 * @param {(text: string) => string} translator
 */
export function setAgentProgressToastTranslator(translator) {
    translateText = typeof translator === 'function' ? translator : text => text;
}

function say(text) {
    if (!text) return '';
    try {
        return translateText(text) || text;
    } catch {
        return text;
    }
}

function normaliseStatus(status) {
    return Object.hasOwn(STATUS_META, status) ? status : 'pending';
}

function prefersReducedMotion(documentRef) {
    if (documentRef?.body?.classList?.contains?.('reduced-motion')) return true;
    try {
        return Boolean(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
    } catch {
        return false;
    }
}

function toastElementOf(toast) {
    const element = toast?.[0];
    return element && typeof element.appendChild === 'function' ? element : null;
}

function make(documentRef, tag, className, text) {
    const element = documentRef.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
}

/**
 * @param {string} key
 * @returns {ReturnType<typeof showAgentProgressToast>|null}
 */
export function getAgentProgressToast(key) {
    return toasts.get(String(key)) ?? null;
}

/** @returns {Array<ReturnType<typeof showAgentProgressToast>>} */
export function getActiveAgentProgressToasts() {
    return [...toasts.values()];
}

/**
 * Closes progress toasts at once, for Stop. Pass a kind to close only that kind.
 * @param {{kind?: 'post-gen'|'companion'}} [options]
 */
export function clearAllAgentProgressToasts({ kind } = {}) {
    for (const toast of [...toasts.values()]) {
        if (!kind || toast.kind === kind) toast.dismiss();
    }
}

/**
 * Opens a progress toast. A second toast with the same key replaces the first.
 * @param {object} options
 * @param {string} options.key
 * @param {string} options.title
 * @param {'post-gen'|'companion'} [options.kind]
 * @param {Array<{id: string, name: string, status?: string, detail?: string}>} options.agents
 * @param {number} [options.doneHoldMs]
 * @param {number} [options.failedHoldMs]
 * @param {object} [options.toastrApi]
 * @param {Document} [options.documentRef]
 */
export function showAgentProgressToast({
    key,
    title,
    kind = 'post-gen',
    agents = [],
    doneHoldMs = AGENT_PROGRESS_DONE_HOLD_MS,
    failedHoldMs = AGENT_PROGRESS_FAILED_HOLD_MS,
    toastrApi = globalThis.toastr,
    documentRef = globalThis.document,
} = {}) {
    const toastKey = String(key);
    toasts.get(toastKey)?.dismiss();

    const entries = new Map();
    for (const agent of agents) {
        const id = String(agent?.id ?? '');
        if (!id || entries.has(id)) continue;
        entries.set(id, {
            id,
            name: String(agent.name || id),
            status: normaliseStatus(agent.status),
            label: '',
            detail: String(agent.detail ?? ''),
        });
    }

    const state = {
        phase: 'running',
        dismissed: false,
        finished: false,
        hovered: false,
        focused: false,
        closeTimer: null,
    };
    const view = {};
    let toast = null;

    const controller = {
        key: toastKey,
        kind,
        title,
        setStatus,
        markRunning: id => setStatus(id, 'running'),
        setCombining,
        finish,
        dismiss,
        getState,
        get element() { return view.root ?? null; },
        get dismissed() { return state.dismissed; },
    };

    function counts() {
        const list = [...entries.values()];
        const settled = list.filter(entry => STATUS_META[entry.status].settled).length;
        return { total: list.length, settled };
    }

    function getState() {
        const { total, settled } = counts();
        return {
            key: toastKey,
            kind,
            title,
            phase: state.phase,
            dismissed: state.dismissed,
            finished: state.finished,
            total,
            settled,
            agents: [...entries.values()].map(entry => ({ ...entry })),
        };
    }

    function chipLabel(entry) {
        return say(entry.label || STATUS_META[entry.status].label);
    }

    function renderChip(entry) {
        const chip = entry.chip;
        if (!chip) return;
        chip.dataset.status = entry.status;
        entry.glyph.textContent = STATUS_META[entry.status].glyph;
        const label = chipLabel(entry);
        chip.setAttribute('aria-label', `${entry.name}: ${label}`);
        chip.setAttribute('title', [label, entry.detail].filter(Boolean).join(' · '));
    }

    function renderProgress() {
        if (!view.root) return;
        const { total, settled } = counts();
        const shown = state.phase === 'running' ? settled : total;
        const fraction = total ? shown / total : 1;
        view.root.dataset.phase = state.phase;
        if (view.toastElement) view.toastElement.dataset.phase = state.phase;
        view.fill.style.setProperty('--ica-progress', String(fraction));
        view.track.setAttribute('aria-valuemax', String(total));
        view.track.setAttribute('aria-valuenow', String(shown));
        view.count.textContent = `${shown}/${total}`;
        const phaseLabel = say(PHASE_LABELS[state.phase]);
        view.phase.textContent = phaseLabel;
        view.phase.hidden = !phaseLabel;
    }

    function announce(text) {
        if (view.live) view.live.textContent = text ? `${say(title)}: ${text}` : '';
    }

    function clearCloseTimer() {
        if (state.closeTimer !== null) {
            clearTimeout(state.closeTimer);
            state.closeTimer = null;
        }
    }

    function scheduleClose() {
        clearCloseTimer();
        if (!state.finished || state.dismissed || state.hovered || state.focused) return;
        const holdMs = state.phase === 'failed' ? failedHoldMs : doneHoldMs;
        state.closeTimer = setTimeout(() => {
            state.closeTimer = null;
            dismiss();
        }, holdMs);
    }

    function setStatus(id, status, { label = '', detail } = {}) {
        const entry = entries.get(String(id));
        if (!entry || state.finished) return controller;
        entry.status = normaliseStatus(status);
        entry.label = String(label || '');
        if (detail !== undefined) entry.detail = String(detail ?? '');
        renderChip(entry);
        renderProgress();
        return controller;
    }

    function setCombining(active) {
        if (state.finished) return controller;
        const next = active ? 'combining' : 'running';
        if (state.phase === next) return controller;
        state.phase = next;
        renderProgress();
        if (active) announce(say(PHASE_LABELS.combining));
        return controller;
    }

    /**
     * @param {{failed?: boolean, cancelled?: boolean}} [outcome]
     */
    function finish({ failed = false, cancelled = false } = {}) {
        if (state.finished) return controller;
        for (const entry of entries.values()) {
            if (!STATUS_META[entry.status].settled) {
                entry.status = cancelled ? 'cancelled' : 'skipped';
                entry.label = '';
                renderChip(entry);
            }
        }
        state.phase = cancelled ? 'stopped' : (failed ? 'failed' : 'done');
        state.finished = true;
        renderProgress();
        announce(say(PHASE_LABELS[state.phase]));
        scheduleClose();
        return controller;
    }

    function forget() {
        state.dismissed = true;
        clearCloseTimer();
        if (toasts.get(toastKey) === controller) toasts.delete(toastKey);
    }

    function dismiss() {
        if (state.dismissed) return controller;
        forget();
        if (!toast || !toastrApi) return controller;
        if (prefersReducedMotion(documentRef) && typeof toastrApi.remove === 'function') {
            toast.stop?.(true, true);
            toast.hide?.();
            toastrApi.remove(toast);
            toastrApi.options?.onHidden?.();
        } else {
            toastrApi.clear?.(toast, { force: true });
        }
        return controller;
    }

    function build(toastElement) {
        const root = make(documentRef, 'div', 'ica--progress');
        root.dataset.kind = kind;
        root.setAttribute('role', 'group');
        root.setAttribute('aria-label', say(title));

        const stripe = make(documentRef, 'span', 'ica--progress-stripe');
        stripe.setAttribute('aria-hidden', 'true');

        const head = make(documentRef, 'div', 'ica--progress-head');
        const heading = make(documentRef, 'strong', 'ica--progress-title', say(title));
        const phase = make(documentRef, 'span', 'ica--progress-phase');
        phase.hidden = true;
        const close = make(documentRef, 'button', 'ica--progress-close', '×');
        close.type = 'button';
        close.setAttribute('aria-label', say('Hide Agent progress'));
        close.setAttribute('title', say('Hide Agent progress'));
        close.addEventListener('click', event => {
            event.preventDefault?.();
            event.stopPropagation?.();
            dismiss();
        });
        head.append(heading, phase, close);

        const row = make(documentRef, 'div', 'ica--progress-row');
        const track = make(documentRef, 'div', 'ica--progress-track');
        track.setAttribute('role', 'progressbar');
        track.setAttribute('aria-label', say('Agents finished'));
        track.setAttribute('aria-valuemin', '0');
        const fill = make(documentRef, 'span', 'ica--progress-fill');
        fill.setAttribute('aria-hidden', 'true');
        track.append(fill);
        const count = make(documentRef, 'span', 'ica--progress-count');
        count.setAttribute('aria-hidden', 'true');
        row.append(track, count);

        const chips = make(documentRef, 'ul', 'ica--progress-chips');
        for (const entry of entries.values()) {
            const chip = make(documentRef, 'li', 'ica--progress-chip');
            const glyph = make(documentRef, 'span', 'ica--progress-glyph');
            glyph.setAttribute('aria-hidden', 'true');
            const name = make(documentRef, 'span', 'ica--progress-name', entry.name);
            chip.append(glyph, name);
            chips.append(chip);
            entry.chip = chip;
            entry.glyph = glyph;
        }

        const live = make(documentRef, 'span', 'ica--progress-live');
        live.setAttribute('aria-live', 'polite');

        root.append(stripe, head, row, chips, live);
        Object.assign(view, { root, toastElement, phase, track, fill, count, live, close });

        toastElement.classList.add(AGENT_PROGRESS_TOAST_CLASS);
        toastElement.dataset.agentProgressKey = toastKey;
        toastElement.setAttribute('aria-live', 'off');
        const pause = () => scheduleClose();
        toastElement.addEventListener('mouseenter', () => { state.hovered = true; pause(); });
        toastElement.addEventListener('mouseleave', () => { state.hovered = false; pause(); });
        toastElement.addEventListener('focusin', () => { state.focused = true; pause(); });
        toastElement.addEventListener('focusout', event => {
            state.focused = Boolean(event?.relatedTarget && toastElement.contains?.(event.relatedTarget));
            pause();
        });

        const message = toastElement.querySelector?.('.toast-message');
        if (message) {
            message.replaceChildren(root);
        } else {
            toastElement.append(root);
        }
        toastElement.querySelector?.('.toast-title')?.remove?.();
    }

    if (entries.size && toastrApi && typeof toastrApi.info === 'function') {
        const reducedMotion = prefersReducedMotion(documentRef);
        toast = toastrApi.info('', '', {
            timeOut: 0,
            extendedTimeOut: 0,
            tapToDismiss: false,
            closeButton: false,
            escapeHtml: true,
            newestOnTop: false,
            showDuration: reducedMotion ? 0 : 200,
            hideDuration: reducedMotion ? 0 : 200,
            onHidden: () => {
                forget();
                toastrApi.options?.onHidden?.();
            },
        });
        const toastElement = toastElementOf(toast);
        if (toastElement && typeof documentRef?.createElement === 'function') {
            build(toastElement);
            for (const entry of entries.values()) renderChip(entry);
            renderProgress();
        }
    }

    if (entries.size) toasts.set(toastKey, controller);
    else state.dismissed = true;
    return controller;
}
