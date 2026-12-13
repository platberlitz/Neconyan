import { setImageSource } from '../../loaded-images.js';
import { spriteFor } from '../shared/gm-face.js';
import { isCatArtUrl } from '../shared/beats.js';
import { button, h } from '../ui.js';

export const WORKING_ESCAPE_MS = 15_000;
export const WORKING_SLOW_MS = 20_000;
export const WORKING_TEMPLATE_MS = 60_000;
export const WORKING_STALL_MS = 300_000;

function formatElapsed(ms) {
    const seconds = Math.max(0, Math.floor(ms / 1000));
    if (seconds < 60) return `${seconds}s`;
    const mins = Math.floor(seconds / 60);
    const rem = seconds % 60;
    return `${mins}m ${String(rem).padStart(2, '0')}s`;
}

const POLISH_STEP_DETAILS = Object.freeze({
    proofread: 'Tightening the prose...',
    humanise: 'Sharpening the dialogue...',
    'trope-check': 'Checking for stale tropes...',
    'trope-rewrite': 'Steering past a trope...',
});

function detailFromProgress(progress) {
    if (!progress || typeof progress !== 'object') return '';
    if (progress.phase === 'retrying') {
        const attempt = Number(progress.attempt) || 2;
        return `Retrying with the model (attempt ${attempt})`;
    }
    const step = String(progress.step || '').replace(/:rewrite$/, '');
    if (POLISH_STEP_DETAILS[step]) return POLISH_STEP_DETAILS[step];
    if (progress.phase === 'polishing') return 'Polishing the scene';
    if (progress.detail) return String(progress.detail);
    return '';
}

/**
 * Calm live progress card shown wherever a model or background job runs.
 * Shows the current step label, elapsed time, 20 s / 60 s / 300 s cues, and
 * optional 'Use the house template' / Cancel / Retry actions.
 */
export function createWorkingCard({
    label = 'Working...',
    detail = '',
    gm = null,
    kittyless = false,
    compact = false,
    escapeAtMs = WORKING_ESCAPE_MS,
    slowAtMs = WORKING_SLOW_MS,
    showTemplateAtMs = WORKING_TEMPLATE_MS,
    stallAtMs = WORKING_STALL_MS,
    onTemplate = null,
    onCancel = null,
    onRetry = null,
    className = '',
} = {}) {
    let active = true;
    let busyAction = false;
    let startedAt = Date.now();
    let timer = 0;
    let currentLabel = String(label || 'Working...');
    let currentDetail = String(detail || '');
    let currentPhase = 'calling';

    const faceUrl = gm ? spriteFor(gm.sprites, 'thinking') : '';
    const showFace = Boolean(faceUrl) && !(kittyless && isCatArtUrl(faceUrl));
    const face = showFace
        ? h('img', { class: 'bk-working-face', alt: '', decoding: 'async' })
        : null;
    if (face) setImageSource(face, faceUrl);

    const dots = h('span', { class: 'bk-working-dots', 'aria-hidden': 'true' }, [
        h('span', { class: 'bk-working-dot' }),
        h('span', { class: 'bk-working-dot' }),
        h('span', { class: 'bk-working-dot' }),
    ]);

    const labelEl = h('strong', { class: 'bk-working-label', text: currentLabel });
    const detailEl = h('span', { class: 'bk-quiet bk-working-detail', text: currentDetail, hidden: !currentDetail });
    const timerEl = h('span', { class: 'bk-quiet bk-working-timer', text: '0s', 'aria-hidden': 'true' });
    const cueEl = h('p', { class: 'bk-quiet bk-working-cue', hidden: true });

    const templateBtn = onTemplate
        ? button('Use the house template', {
            variant: 'quiet',
            iconName: 'fa-feather',
            className: 'bk-working-template',
            onclick: () => void runAction(onTemplate),
        })
        : null;
    const cancelBtn = onCancel
        ? button('Cancel', {
            variant: 'quiet',
            className: 'bk-working-cancel',
            onclick: () => void runAction(onCancel),
        })
        : null;
    const retryBtn = onRetry
        ? button('Retry', {
            variant: 'quiet',
            iconName: 'fa-rotate-right',
            className: 'bk-working-retry',
            onclick: () => void runAction(onRetry),
        })
        : null;
    const liveMount = h('div', { hidden: true, dataset: { bkLiveStory: 'idle' } });
    const actionsRow = h('div', { class: 'bk-working-actions', hidden: true });

    let livePresenter = null;
    let liveLoading = null;
    let liveQueue = [];
    let liveEpoch = 0;

    const element = h('div', {
        class: ['bk-working', compact ? 'bk-working-compact' : '', className].filter(Boolean).join(' '),
        role: 'status',
        'aria-live': 'polite',
        dataset: { bkWorking: 'active' },
    }, [
        h('div', { class: 'bk-working-row' }, [
            face,
            dots,
            h('div', { class: 'bk-working-copy' }, [labelEl, detailEl]),
            timerEl,
        ].filter(Boolean)),
        liveMount,
        cueEl,
        actionsRow,
    ]);

    async function runAction(fn) {
        if (busyAction || !fn) return;
        busyAction = true;
        refreshButtons();
        try {
            await fn();
        } finally {
            busyAction = false;
            refreshButtons();
        }
    }

    function refreshButtons() {
        if (templateBtn) templateBtn.disabled = busyAction;
        if (cancelBtn) cancelBtn.disabled = busyAction;
        if (retryBtn) retryBtn.disabled = busyAction;
    }

    function tick() {
        if (!active) return;
        const elapsed = Math.max(0, Date.now() - startedAt);
        timerEl.textContent = formatElapsed(elapsed);
        let cue = '';
        if (elapsed >= stallAtMs) {
            cue = onTemplate
                ? 'This is taking too long. You can switch to the house template or retry.'
                : 'This is taking too long. You can wait a moment longer or try again.';
        } else if (elapsed >= showTemplateAtMs) {
            cue = onTemplate
                ? 'Taking longer than usual: you can keep waiting or switch to the house template.'
                : 'Taking longer than usual: still waiting on the model.';
        } else if (elapsed >= slowAtMs) {
            cue = 'Still working...';
        }
        cueEl.textContent = cue;
        cueEl.hidden = !cue;

        const showTemplate = Boolean(templateBtn) && (elapsed >= escapeAtMs || currentPhase === 'retrying');
        const showCancel = Boolean(cancelBtn) && elapsed >= slowAtMs;
        const showRetry = Boolean(retryBtn) && elapsed >= stallAtMs;
        const buttons = [
            showTemplate ? templateBtn : null,
            showRetry ? retryBtn : null,
            showCancel ? cancelBtn : null,
        ].filter(Boolean);
        actionsRow.replaceChildren(...buttons);
        actionsRow.hidden = buttons.length === 0;
        refreshButtons();
    }

    function startTimer() {
        if (timer) return;
        tick();
        timer = setInterval(tick, 1000);
    }

    function stopTimer() {
        if (!timer) return;
        clearInterval(timer);
        timer = 0;
    }

    function setLabel(nextLabel, nextDetail = '') {
        if (nextLabel) {
            currentLabel = String(nextLabel);
            labelEl.textContent = currentLabel;
        }
        currentDetail = String(nextDetail || '');
        detailEl.textContent = currentDetail;
        detailEl.hidden = !currentDetail;
        tick();
    }

    function setProgress(progress) {
        if (!progress || typeof progress !== 'object') return;
        if (progress.startedAt && Number.isFinite(Number(progress.startedAt))) {
            startedAt = Number(progress.startedAt);
        }
        currentPhase = String(progress.phase || 'calling');
        if (progress.label) {
            currentLabel = String(progress.label);
            labelEl.textContent = currentLabel;
        }
        currentDetail = detailFromProgress(progress);
        detailEl.textContent = currentDetail;
        detailEl.hidden = !currentDetail;
        tick();
    }

    function setActive(nextActive) {
        active = Boolean(nextActive);
        element.hidden = !active;
        element.dataset.bkWorking = active ? 'active' : 'idle';
        if (active) {
            startedAt = Date.now();
            startTimer();
        } else {
            stopTimer();
        }
    }

    function setStream(event) {
        if (!active || !event) return;
        if (livePresenter) {
            livePresenter.apply(event);
            return;
        }
        liveQueue.push(event);
        if (!liveLoading) {
            const epoch = liveEpoch;
            liveLoading = import('./live-story.js').then(({ createLiveStoryPresenter }) => {
                liveLoading = null;
                if (!active || epoch !== liveEpoch) return;
                livePresenter = createLiveStoryPresenter(liveMount);
                for (const item of liveQueue.splice(0)) livePresenter.apply(item);
            }).catch(() => {
                liveLoading = null;
            });
        }
    }

    function clearStream() {
        liveEpoch += 1;
        liveQueue = [];
        livePresenter?.clear();
        liveMount.hidden = true;
    }

    function destroy() {
        active = false;
        stopTimer();
        clearStream();
    }

    startTimer();
    return { element, setProgress, setLabel, setActive, setStream, clearStream, destroy };
}
