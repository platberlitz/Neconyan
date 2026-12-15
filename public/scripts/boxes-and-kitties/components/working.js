/* Calm live working indicator for model calls and background jobs. */
import { setImageSource } from '../../loaded-images.js';
import { isCatArtUrl } from '../shared/beats.js';
import { spriteFor } from '../shared/gm-face.js';
import { button, h } from '../ui.js';

export const WORKING_ESCAPE_MS = 10_000;
export const WORKING_SLOW_MS = 20_000;
export const WORKING_TEMPLATE_MS = 60_000;
export const WORKING_STALL_MS = 300_000;

const formatElapsed = ms => {
    const s = Math.max(0, Math.floor(ms / 1000));
    return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
};

const POLISH_STEP_DETAILS = Object.freeze({
    proofread: 'Proofreading prose...',
    humanise: 'Tightening dialogue...',
    'trope-check': 'Checking story craft...',
    'trope-rewrite': 'Steering past a trope...',
});

export function detailFromProgress(progress) {
    if (!progress || typeof progress !== 'object') return '';
    if (progress.phase === 'retrying') return `Retrying with the model (attempt ${Number(progress.attempt) || 2})`;
    const rawStep = String(progress.step || '');
    if (progress.phase === 'revising' || rawStep.endsWith(':rewrite')) return progress.detail ? String(progress.detail) : 'Refining the draft...';
    const step = rawStep.replace(/:rewrite$/, '');
    return POLISH_STEP_DETAILS[step] || (progress.detail ? String(progress.detail) : '');
}

export function createWorkingCard({
    label = 'Working...', detail = '', gm = null, kittyless = false, compact = false,
    escapeAtMs = WORKING_ESCAPE_MS, slowAtMs = WORKING_SLOW_MS,
    showTemplateAtMs = WORKING_TEMPLATE_MS, stallAtMs = WORKING_STALL_MS,
    onTemplate = null, onCancel = null, onRetry = null, className = '',
} = {}) {
    let active = true, busyAction = false, startedAt = Date.now(), timer = 0;
    let currentLabel = String(label || 'Working...'), currentDetail = String(detail || ''), currentPhase = 'calling';

    const faceUrl = gm ? spriteFor(gm.sprites, 'thinking') : '';
    const face = (faceUrl && !(kittyless && isCatArtUrl(faceUrl))) ? h('img', { class: 'bk-working-face', alt: '', decoding: 'async' }) : null;
    if (face) setImageSource(face, faceUrl);

    const dots = h('span', { class: 'bk-working-dots', 'aria-hidden': 'true' }, [
        h('span', { class: 'bk-working-dot' }), h('span', { class: 'bk-working-dot' }), h('span', { class: 'bk-working-dot' }),
    ]);
    const labelEl = h('strong', { class: 'bk-working-label', text: currentLabel });
    const detailEl = h('span', { class: 'bk-quiet bk-working-detail', text: currentDetail, hidden: !currentDetail });
    const timerEl = h('span', { class: 'bk-quiet bk-working-timer', text: '0s', 'aria-hidden': 'true' });
    const cueEl = h('p', { class: 'bk-quiet bk-working-cue', hidden: true });

    const templateBtn = onTemplate ? button('Use the house template', { variant: 'quiet', iconName: 'fa-feather', className: 'bk-working-template', onclick: () => void runAction(onTemplate) }) : null;
    const cancelBtn = onCancel ? button('Cancel', { variant: 'quiet', className: 'bk-working-cancel', onclick: () => void runAction(onCancel) }) : null;
    const retryBtn = onRetry ? button('Retry', { variant: 'quiet', iconName: 'fa-rotate-right', className: 'bk-working-retry', onclick: () => void runAction(onRetry) }) : null;
    const actionsRow = h('div', { class: 'bk-working-actions', hidden: true });

    const element = h('div', {
        class: ['bk-working', compact ? 'bk-working-compact' : '', className].filter(Boolean).join(' '),
        role: 'status', 'aria-live': 'polite',
        dataset: { bkWorking: 'active', ...(compact ? { bkCompact: 'true' } : {}) },
    }, [
        h('div', { class: 'bk-working-row' }, [face, dots, h('div', { class: 'bk-working-copy' }, [labelEl, detailEl]), timerEl].filter(Boolean)),
        cueEl, actionsRow,
    ]);

    async function runAction(fn) {
        if (busyAction || !fn) return;
        busyAction = true; refreshButtons();
        try { await fn(); } finally { busyAction = false; refreshButtons(); }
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
            cue = onTemplate ? 'This is taking too long. You can switch to the house template or retry.' : 'This is taking too long. You can wait a moment longer or try again.';
        } else if (elapsed >= showTemplateAtMs) {
            cue = onTemplate ? 'Taking longer than usual: you can keep waiting or switch to the house template.' : 'Taking longer than usual: still waiting on the model.';
        } else if (elapsed >= slowAtMs) {
            cue = 'Still working...';
        }
        cueEl.textContent = cue; cueEl.hidden = !cue;
        const buttons = [
            templateBtn && (elapsed >= escapeAtMs || currentPhase === 'retrying') ? templateBtn : null,
            retryBtn && elapsed >= stallAtMs ? retryBtn : null,
            cancelBtn && elapsed >= slowAtMs ? cancelBtn : null,
        ].filter(Boolean);
        actionsRow.replaceChildren(...buttons);
        actionsRow.hidden = buttons.length === 0;
        refreshButtons();
    }

    const startTimer = () => { if (!timer) { tick(); timer = setInterval(tick, 1000); } };
    const stopTimer = () => { if (timer) { clearInterval(timer); timer = 0; } };

    function setLabel(nextLabel, nextDetail = '') {
        if (nextLabel) { currentLabel = String(nextLabel); labelEl.textContent = currentLabel; }
        currentDetail = String(nextDetail || '');
        detailEl.textContent = currentDetail; detailEl.hidden = !currentDetail;
        tick();
    }

    function setProgress(progress) {
        if (!progress || typeof progress !== 'object') return;
        if (progress.startedAt && Number.isFinite(Number(progress.startedAt))) startedAt = Number(progress.startedAt);
        currentPhase = String(progress.phase || 'calling');
        if (progress.label) { currentLabel = String(progress.label); labelEl.textContent = currentLabel; }
        currentDetail = detailFromProgress(progress);
        detailEl.textContent = currentDetail; detailEl.hidden = !currentDetail;
        tick();
    }

    function setActive(nextActive) {
        active = Boolean(nextActive);
        element.hidden = !active;
        element.dataset.bkWorking = active ? 'active' : 'idle';
        if (active) { startedAt = Date.now(); startTimer(); } else stopTimer();
    }

    function setCompact(nextCompact) {
        const isCompact = Boolean(nextCompact);
        if (element.classList) element.classList.toggle('bk-working-compact', isCompact);
        else element.className = isCompact ? 'bk-working bk-working-compact' : 'bk-working';
        if (isCompact) element.setAttribute('data-bk-compact', 'true');
        else element.removeAttribute('data-bk-compact');
    }

    const noop = () => {};
    startTimer();
    return { element, setProgress, setLabel, setActive, setCompact, setStream: noop, clearStream: noop, destroy: () => { active = false; stopTimer(); } };
}
