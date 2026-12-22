/**
 * Passage variations on the host's own versions (`message.swipes` + `swipe_info`).
 * Prose lives only in `swipes[]`; Story Studio adds a small `variationMeta` to
 * `swipe_info[i].extra.story_mode` saying where a version came from. Also owns the
 * hover bar on a passage, the inline Whole-Passage Refine and the hand-edit snapshots.
 */

import { captureSource, sourceIsCurrent } from './state-contract.js';
import * as api from './api.js';
import { BODY_CLASS, EXTRA_KEY, isManuscriptBlock } from './core.js';
import { diffStats, diffWords, renderDiffSegments } from './diff.js';
import { button, floatRoot, h, hideFloat, iconButton, isFloatOpen, onDismiss, placeFixed, showFloat } from './dom.js';
import { appendManualSwipe, selectManualSwipe } from '../../../../manual-swipe.js';

export const MAX_AUTO_EDIT_SNAPSHOTS = 10;
export const MIN_SNAPSHOT_CHANGE = 24;
export const VARIATION_SOURCES = Object.freeze(['generate', 'refine', 'manual']);
/** Marks the versions kept automatically before a large hand edit; only these are ever pruned. */
export const AUTO_EDIT_NOTE = 'Before hand edit';
const VARIATION_MODEL = 'Story Studio';

export const REFINE_CHIPS = Object.freeze([
    Object.freeze({ id: 'tighten', label: 'Tighten pacing', instruction: 'Tighten the pacing: cut slack and repetition, and keep the scene moving.' }),
    Object.freeze({ id: 'emotion', label: 'Deepen emotion', instruction: 'Deepen the emotion: let the characters\' feelings show through reaction, body and inner response.' }),
    Object.freeze({ id: 'continuity', label: 'Fix continuity', instruction: 'Fix continuity slips against the text around it: names, places, objects, timing and who knows what.' }),
]);

// ---------------------------------------------------------------- pure helpers

/** Size of the changed stretch between two texts, after their shared start and end. */
export function changeSize(previousText, nextText) {
    const a = String(previousText ?? '');
    const b = String(nextText ?? '');
    if (a === b) return 0;
    let head = 0;
    const limit = Math.min(a.length, b.length);
    while (head < limit && a[head] === b[head]) head++;
    let tail = 0;
    while (tail < limit - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
    return Math.max(a.length - head - tail, b.length - head - tail);
}

export function makeVariationMeta(source, { note = '', at = Date.now() } = {}) {
    const meta = { source: VARIATION_SOURCES.includes(source) ? source : 'manual', at: Number(at) || Date.now() };
    const text = String(note ?? '').trim();
    if (text) meta.note = text.slice(0, 120);
    return meta;
}

/** The `variationMeta` of version `index` (the shown one by default), or null. */
export function getVariationMeta(message, index = message?.swipe_id ?? 0) {
    const meta = message?.swipe_info?.[index]?.extra?.[EXTRA_KEY]?.variationMeta;
    return meta && typeof meta === 'object' ? meta : null;
}

export function isAutoEditSnapshot(message, index) {
    const meta = getVariationMeta(message, index);
    return meta?.source === 'manual' && meta.note === AUTO_EDIT_NOTE;
}

/** `{ index, count, meta }` for the version a passage shows. */
export function variationState(message) {
    const count = Array.isArray(message?.swipes) && message.swipes.length > 0 ? message.swipes.length : 1;
    const index = count > 1 ? Math.min(count - 1, Math.max(0, Number(message.swipe_id) || 0)) : 0;
    return { index, count, meta: count > 1 ? getVariationMeta(message, index) : null };
}

export function variationLabel(message) {
    const { index, count } = variationState(message);
    return `${index + 1} / ${count}`;
}

/** Writes the shown text (and its extra) back into its version slot, as the host's syncMesToSwipe does. */
export function syncCurrentVariation(message) {
    if (!message || !Array.isArray(message.swipes) || message.swipes.length === 0) return;
    const id = Math.min(message.swipes.length - 1, Math.max(0, Number(message.swipe_id) || 0));
    message.swipes[id] = message.mes;
    if (!Array.isArray(message.swipe_info)) message.swipe_info = message.swipes.map(() => ({}));
    const info = message.swipe_info[id] ?? (message.swipe_info[id] = {});
    const meta = info.extra?.[EXTRA_KEY]?.variationMeta;
    info.extra = structuredClone(message.extra ?? {});
    if (meta) info.extra[EXTRA_KEY] = { ...(info.extra[EXTRA_KEY] ?? {}), variationMeta: meta };
}

/**
 * Adds `text` as another version of the passage without showing it. Its `swipe_info` carries the
 * host's manual fields plus `story_mode.variationMeta`; no prose goes into extra. Returns the index.
 */
export function appendVariation(message, text, { source = 'manual', note = '', at = Date.now(), sendDate } = {}) {
    syncCurrentVariation(message);
    const index = appendManualSwipe(message, String(text ?? ''), {
        sendDate: sendDate ?? message.send_date ?? new Date(at).toISOString(),
        model: VARIATION_MODEL,
    });
    const info = message.swipe_info[index];
    info.extra = { ...(info.extra ?? {}), [EXTRA_KEY]: { variationMeta: makeVariationMeta(source, { note, at }) } };
    return index;
}

/** Shows version `index`, keeping the current one's edits in its own slot first. */
export function selectVariation(message, index) {
    const count = Array.isArray(message?.swipes) ? message.swipes.length : 0;
    const target = Number(index);
    if (!Number.isInteger(target) || target < 0 || target >= count) return false;
    if (target === (Number(message.swipe_id) || 0)) return false;
    syncCurrentVariation(message);
    selectManualSwipe(message, target);
    return true;
}

/** Drops a version that is not shown. */
export function removeVariation(message, index) {
    const count = Array.isArray(message?.swipes) ? message.swipes.length : 0;
    const current = Number(message?.swipe_id) || 0;
    if (count <= 1 || !Number.isInteger(index) || index < 0 || index >= count || index === current) return false;
    message.swipes.splice(index, 1);
    if (Array.isArray(message.swipe_info)) message.swipe_info.splice(index, 1);
    if (index < current) message.swipe_id = current - 1;
    return true;
}

function autoSnapshotIndices(message) {
    return message.swipes.map((_, i) => i).filter((i) => isAutoEditSnapshot(message, i));
}

/**
 * Keeps `previousText` as a hidden version after a large hand edit left `nextText` showing.
 * Only the automatic hand-edit versions are capped at MAX_AUTO_EDIT_SNAPSHOTS (oldest go first);
 * generated and refined versions are never pruned. Returns the new index, or -1 when skipped.
 */
export function applyManualSnapshot(message, previousText, nextText, { at = Date.now(), limit = MAX_AUTO_EDIT_SNAPSHOTS } = {}) {
    const before = String(previousText ?? '');
    if (!message || !before.trim() || changeSize(before, nextText) < MIN_SNAPSHOT_CHANGE) return -1;
    syncCurrentVariation(message);
    if (Array.isArray(message.swipes) && message.swipes.includes(before)) return -1;
    const current = Number(message.swipe_id) || 0;
    let added = appendVariation(message, before, { source: 'manual', note: AUTO_EDIT_NOTE, at });
    message.swipe_id = current;
    let autos = autoSnapshotIndices(message);
    while (autos.length > Math.max(1, limit)) {
        const oldest = autos.find((i) => i !== message.swipe_id);
        if (oldest === undefined || !removeVariation(message, oldest)) break;
        if (oldest < added) added--;
        autos = autoSnapshotIndices(message);
    }
    return added;
}

/** The passage with up to two neighbouring passages each side, for a whole-passage rewrite. */
export function refineWindow(chat, mesId, count = 2, context = {}) {
    const list = Array.isArray(chat) ? chat : [];
    const text = String(list[mesId]?.mes ?? '');
    const pick = (from, step) => {
        const out = [];
        for (let i = from; i >= 0 && i < list.length && out.length < count; i += step) {
            const block = list[i];
            const value = String(block?.mes ?? '').trim();
            if (api.rewriteVisible(block, context) && value) out.push(value);
        }
        return out;
    };
    const before = pick(mesId - 1, -1).reverse();
    const after = pick(mesId + 1, 1);
    const head = before.length ? `${before.join('\n\n')}\n\n` : '';
    const tail = after.length ? `\n\n${after.join('\n\n')}` : '';
    return { value: `${head}${text}${tail}`, start: head.length, end: head.length + text.length };
}

export function refineInstruction(choice) {
    const chip = REFINE_CHIPS.find((item) => item.id === choice || item.label === choice);
    return chip ? chip.instruction : String(choice ?? '').trim();
}

// ---------------------------------------------------------------- callbacks from other features

const callbacks = { onReadAloud: null, onIllustrate: null, onSetCutoff: null };
const actions = { onBranch: null, onArchive: null };

/** Other features plug passage actions in here: `{ onReadAloud, onIllustrate, onSetCutoff }`, each `(mesId) => void`. */
export function registerPassageCallbacks(partial = {}) {
    for (const key of Object.keys(callbacks)) {
        if (key in partial) callbacks[key] = typeof partial[key] === 'function' ? partial[key] : null;
    }
    lastBarKey = '';
    if (bar?.isConnected) renderBar();
}

/** Wires Branch timeline and Archive passage into the passage menu. */
export function setPassageActions(partial = {}) {
    for (const key of Object.keys(actions)) {
        if (key in partial) actions[key] = typeof partial[key] === 'function' ? partial[key] : null;
    }
}

// ---------------------------------------------------------------- effects on the open chat

function chat() {
    return api.ctx().chat ?? [];
}

function messageEl(mesId) {
    return document.querySelector(`#chat .mes[mesid="${mesId}"]`);
}

function emitUpdated(mesId) {
    const context = api.ctx();
    try {
        context.eventSource?.emit?.(context.eventTypes?.MESSAGE_UPDATED, mesId);
    } catch (error) {
        console.debug('[Story Mode] Could not announce the passage update.', error);
    }
}

async function commit(mesId, message, before, announce = true) {
    const context = api.ctx();
    const owner = captureSource(context);
    const attempted = structuredClone(message);
    try {
        if (await context.saveChat({ throwOnError: true }) !== true) throw new Error('The version could not be saved.');
    } catch (error) {
        if (context.chat[mesId] === message) {
            api.restoreMessage(message, before, attempted);
        }
        throw error;
    }
    if (!sourceIsCurrent(owner, api.ctx()) || api.ctx().chat[mesId] !== message) throw new Error('The story changed while saving the version.');
    if (announce) {
        context.updateMessageBlock?.(mesId, message);
        api.clearSelectionHistory();
        emitUpdated(mesId);
    }
}

/**
 * Called when a hand edit closes. With Snapshot on save on and a change of MIN_SNAPSHOT_CHANGE
 * characters or more, the text from before the edit stays as a hidden version.
 */
export async function recordManualEditSnapshot(mesId, previousText, nextText) {
    if (!api.getSettings().autoSnapshotEdits) return false;
    const message = chat()[mesId];
    if (!isManuscriptBlock(message) || String(message.mes ?? '') !== String(nextText ?? '')) return false;
    const before = structuredClone(message);
    const index = applyManualSnapshot(message, previousText, nextText);
    if (index < 0) return false;
    try {
        await commit(mesId, message, before, false);
    } catch (error) {
        api.toast('error', error.message);
        return false;
    }
    refreshPassageBar();
    return true;
}

/** Shows the next (`step` 1) or previous (-1) version of a passage. */
export async function stepVariation(mesId, step) {
    if (api.isBusy()) return false;
    const owner = captureSource(api.ctx());
    const message = owner.chat[mesId];
    const revision = JSON.stringify(message);
    if (!await api.finishOpenEdit() || !sourceIsCurrent(owner, api.ctx())
        || chat()[mesId] !== message || JSON.stringify(message) !== revision) return false;
    const { index, count } = variationState(message);
    if (!message || count < 2) return false;
    const target = (index + step + count) % count;
    const before = structuredClone(message);
    if (!selectVariation(message, target)) return false;
    try {
        await commit(mesId, message, before);
    } catch (error) {
        api.toast('error', error?.message || 'The version could not be saved.');
        return false;
    }
    refreshPassageBar();
    return true;
}

// ---------------------------------------------------------------- Whole-Passage Refine

let refine = null;

function refineNode(mesId) {
    const mes = messageEl(mesId);
    if (!mes) return null;
    let node = mes.querySelector('.sbstory-refine');
    if (!node) {
        node = h('section', 'sbstory-refine', '', { 'aria-label': 'Refine passage', dataset: { sbstoryRefineFor: String(mesId) } });
        const text = mes.querySelector('.mes_text');
        if (text) text.after(node);
        else (mes.querySelector('.mes_block') ?? mes).append(node);
    }
    return node;
}

function renderRefinePreview(request) {
    const segments = diffWords(request.source, request.result);
    const stats = diffStats(segments);
    const preview = h('div', 'sbstory-refine-preview');
    const meta = h('div', 'sbstory-diff-head');
    meta.append(h('strong', 'sbstory-diff-title', request.label || 'Refined'));
    meta.append(h('span', 'sbstory-diff-stats', `${stats.added} added, ${stats.removed} removed`));
    preview.append(meta);
    const body = h('div', 'sbstory-diff-body sbstory-refine-diff', '', { 'data-i18n-ignore': true });
    body.append(renderDiffSegments(segments));
    preview.append(body);
    const row = h('div', 'sbstory-refine-actions');
    row.append(
        button('Try Again', { className: 'sbstory-refine-again', title: 'Write another version with the same instruction', onClick: () => runRefine(request.instruction) }),
        button('Cancel', { className: 'sbstory-refine-cancel', title: 'Close without changing the passage', onClick: () => closePassageRefine() }),
        button('Accept as variation', {
            className: 'menu_button_primary sbstory-refine-accept',
            title: 'Keep this as a new version of the passage and show it',
            onClick: () => acceptRefine(),
        }),
    );
    preview.append(row);
    return preview;
}

function renderRefine() {
    if (!refine) return;
    const node = refineNode(refine.mesId);
    if (!node) {
        closePassageRefine();
        return;
    }
    refine.node = node;
    node.replaceChildren();
    const head = h('div', 'sbstory-refine-head');
    head.append(h('strong', 'sbstory-refine-title', 'Refine passage'));
    head.append(iconButton('fa-xmark', 'Close Refine', { className: 'sbstory-refine-close', onClick: () => closePassageRefine() }));
    node.append(head);

    const running = Boolean(refine.controller);
    const { available, reason } = api.storyRewriteControls(refine.target);
    const chips = h('div', 'sbstory-refine-chips', '', { role: 'group', 'aria-label': 'Quick instructions' });
    for (const chip of REFINE_CHIPS) {
        chips.append(button(chip.label, {
            className: 'sbstory-refine-chip',
            title: chip.instruction,
            disabled: running || !available,
            attrs: { 'aria-describedby': 'sbstory-refine-status' },
            pressed: refine.choice === chip.id,
            onClick: () => runRefine(chip.id),
        }));
    }
    node.append(chips);

    const custom = h('div', 'sbstory-refine-custom');
    const input = h('input', 'text_pole sbstory-refine-instruction', '', {
        type: 'text',
        placeholder: 'Or say what should change',
        'aria-label': 'Instruction for the whole passage',
        'data-i18n-ignore': true,
    });
    input.value = refine.custom ?? '';
    input.disabled = running;
    input.addEventListener('input', () => {
        if (refine) refine.custom = input.value;
    });
    input.addEventListener('keydown', (event) => {
        event.stopPropagation();
        if (event.key === 'Enter' && !event.isComposing) {
            event.preventDefault();
            runRefine(input.value);
        } else if (event.key === 'Escape') {
            event.preventDefault();
            closePassageRefine();
        }
    });
    custom.append(input, button('Refine', {
        className: 'sbstory-refine-run',
        title: 'Rewrite the whole passage with this instruction',
        disabled: running || !available,
        attrs: { 'aria-describedby': 'sbstory-refine-status' },
        onClick: () => runRefine(input.value),
    }));
    node.append(custom);

    const status = h('div', 'sbstory-refine-status', reason || refine.status || '', { id: 'sbstory-refine-status', role: 'status', 'aria-live': 'polite' });
    if (running) {
        status.append(button('Stop', { className: 'sbstory-refine-stop', title: 'Stop waiting for the rewrite', onClick: () => stopRefine() }));
    }
    node.append(status);

    if (refine.result?.trim() && !running) node.append(renderRefinePreview(refine));
}

/** Opens the inline Refine bar under passage `mesId`; `prefillInstruction` starts a rewrite straight away. */
export function openPassageRefine(mesId, prefillInstruction = '') {
    const id = Number(mesId);
    const message = chat()[id];
    if (!isManuscriptBlock(message)) return false;
    if (refine && (refine.mesId !== id || refine.message !== message || !sourceIsCurrent(refine.owner, api.ctx()))) closePassageRefine();
    refine ??= { mesId: id, owner: captureSource(api.ctx()), message, custom: '', status: '', result: '', controller: null,
        target: api.captureRewriteTarget({ index: id, start: 0, end: String(message.mes ?? '').length, surface: 'refine' }) };
    renderRefine();
    if (!refine) return false;
    const prefill = String(prefillInstruction ?? '').trim();
    if (prefill) {
        if (!REFINE_CHIPS.some((chip) => chip.id === prefill || chip.label === prefill)) refine.custom = prefill;
        runRefine(prefill);
    } else {
        refine.node?.querySelector('.sbstory-refine-instruction')?.focus({ preventScroll: true });
    }
    return true;
}

export function closePassageRefine() {
    const current = refine;
    refine = null;
    if (current?.controller) {
        current.controller.abort();
        api.setTransformBusy(false);
    }
    current?.node?.remove();
    globalThis.document?.querySelectorAll('#chat .sbstory-refine').forEach((node) => node.remove());
}

function stopRefine() {
    if (!refine?.controller) return;
    refine.controller.abort('user-stop');
    refine.controller = null;
    api.setTransformBusy(false);
    refine.status = 'Stopped. The passage is unchanged.';
    renderRefine();
}

async function runRefine(choice) {
    if (!refine || refine.controller) return;
    if (!api.storyRewriteControls(refine.target).available) { renderRefine(); return; }
    const instruction = refineInstruction(choice);
    if (!instruction) {
        refine.status = 'Write an instruction first.';
        renderRefine();
        return;
    }
    if (api.isBusy()) {
        refine.status = 'Wait for the current reply to finish.';
        renderRefine();
        return;
    }
    const message = chat()[refine.mesId];
    if (!isManuscriptBlock(message) || !String(message.mes ?? '').trim()) {
        closePassageRefine();
        return;
    }
    const chip = REFINE_CHIPS.find((item) => item.id === choice || item.label === choice);
    const request = refine;
    request.choice = chip?.id ?? null;
    request.instruction = instruction;
    request.label = chip?.label ?? 'Refined';
    request.source = String(message.mes);
    request.result = '';
    request.status = 'Refining the passage...';
    request.controller = new AbortController();
    const { signal } = request.controller;
    api.setTransformBusy(true);
    renderRefine();
    try {
        const window = refineWindow(chat(), request.mesId, 2, api.ctx());
        request.target.neighboursChanged = () => refineWindow(chat(), request.mesId, 2, api.ctx()).value !== window.value;
        const result = await api.transformSelection({ kind: 'refine', instruction, tone: '', ...window, target: request.target, signal,
            onSaving: (saving) => {
                if (refine !== request || signal.aborted) return;
                request.status = saving ? 'Waiting for the story to save...' : 'Refining the passage...';
                renderRefine();
            },
        });
        if (refine !== request || signal.aborted || !api.rewriteTargetCurrent(request.target)) return;
        request.result = String(result ?? '');
        request.status = request.result.trim() ? '' : 'Nothing came back. Try again.';
    } catch (error) {
        if (refine === request && !signal.aborted) request.status = error?.message?.trim() || 'The rewrite failed. Try again.';
    } finally {
        if (refine === request && request.controller?.signal === signal) {
            request.controller = null;
            api.setTransformBusy(false);
            renderRefine();
        }
    }
}

async function acceptRefine() {
    const request = refine;
    if (!request?.result?.trim() || request.controller) return;
    const message = request.message;
    const revision = JSON.stringify(message);
    if (!api.rewriteTargetCurrent(request.target) || !await api.finishOpenEdit()) return;
    if (refine !== request || !sourceIsCurrent(request.owner, api.ctx()) || chat()[request.mesId] !== message) return;
    if (JSON.stringify(message) !== revision || String(message.mes ?? '') !== request.source) {
        request.status = 'The passage changed while you were waiting. Try again.';
        request.result = '';
        renderRefine();
        return;
    }
    const before = structuredClone(message);
    const index = appendVariation(message, request.result, { source: 'refine', note: request.label });
    selectVariation(message, index);
    closePassageRefine();
    try {
        await commit(request.mesId, message, before);
    } catch (error) {
        api.toast('error', error?.message || 'The new version could not be saved.');
    }
    refreshPassageBar();
}

// ---------------------------------------------------------------- the passage bar

let bar = null;
let barFor = null;
let lastBarKey = '';
let menu = null;
let stopMenuDismiss = null;
let listeners = null;

function barKey(mesId, message) {
    const { index, count } = variationState(message);
    return [mesId, index, count, Boolean(callbacks.onReadAloud)].join('|');
}

function renderBar() {
    if (!bar || barFor === null) return;
    const mesId = barFor;
    const message = chat()[mesId];
    const key = barKey(mesId, message);
    if (key === lastBarKey && bar.childElementCount) return;
    lastBarKey = key;
    const { index, count } = variationState(message);
    bar.replaceChildren();
    if (count > 1) {
        const switcher = h('div', 'sbstory-variation-switcher', '', { role: 'group', 'aria-label': 'Versions of this passage' });
        switcher.append(
            iconButton('fa-chevron-left', 'Previous version', { className: 'sbstory-variation-prev', onClick: () => stepVariation(mesId, -1) }),
            h('span', 'sbstory-variation-count', `${index + 1} / ${count}`),
            iconButton('fa-chevron-right', 'Next version', { className: 'sbstory-variation-next', onClick: () => stepVariation(mesId, 1) }),
        );
        bar.append(switcher);
    }
    bar.append(button('Refine', { className: 'sbstory-passage-refine', title: 'Rewrite this whole passage as a new version', onClick: () => openPassageRefine(mesId) }));
    if (callbacks.onReadAloud) {
        bar.append(button('Read Aloud', { className: 'sbstory-passage-read', title: 'Read this passage aloud', onClick: () => callbacks.onReadAloud?.(mesId) }));
    }
    bar.append(iconButton('fa-ellipsis', 'More passage actions', {
        className: 'sbstory-passage-more',
        attrs: { 'aria-haspopup': 'menu', 'aria-expanded': 'false' },
        onClick: (event) => togglePassageMenu(mesId, event?.currentTarget ?? null),
    }));
}

function eligible(mesEl) {
    if (!mesEl || !document.body.classList.contains(BODY_CLASS)) return null;
    const mesId = Number(mesEl.getAttribute('mesid'));
    if (!Number.isInteger(mesId) || !isManuscriptBlock(chat()[mesId])) return null;
    return mesId;
}

/** Moves the passage bar to passage `mesId` (on hover, focus or tap). */
export function showPassageBar(mesId) {
    const mes = messageEl(mesId);
    if (eligible(mes) === null) return;
    bar ??= h('div', 'sbstory-passage-bar', '', { role: 'toolbar', 'aria-label': 'Passage tools' });
    if (barFor !== mesId) {
        barFor = mesId;
        lastBarKey = '';
        closePassageMenu();
        bar.dataset.sbstoryPassageFor = String(mesId);
    }
    const host = mes.querySelector('.mes_block') ?? mes;
    if (bar.parentElement !== host || host.lastElementChild !== bar) host.append(bar);
    renderBar();
}

export function refreshPassageBar() {
    if (barFor === null) return;
    if (!messageEl(barFor)) {
        hidePassageBar();
        return;
    }
    showPassageBar(barFor);
}

export function hidePassageBar() {
    closePassageMenu();
    bar?.remove();
    barFor = null;
    lastBarKey = '';
}

function menuItem(label, onPick) {
    return button(label, {
        className: 'sbstory-passage-menu-item',
        attrs: { role: 'menuitem' },
        onClick: () => {
            closePassageMenu();
            onPick();
        },
    });
}

/** The entries of a passage's `...` menu, for the registered actions only. A blank story has no timelines or Character Chat. */
export function passageMenuLabels({ blank = false } = {}) {
    return [
        !blank && actions.onBranch && 'Branch timeline from here',
        callbacks.onIllustrate && 'Illustrate passage',
        !blank && callbacks.onSetCutoff && 'Set Character Chat cutoff here',
        actions.onArchive && 'Archive passage',
    ].filter(Boolean);
}

function passageMenuItems(mesId) {
    const run = {
        'Branch timeline from here': () => actions.onBranch?.(mesId),
        'Illustrate passage': () => callbacks.onIllustrate?.(mesId),
        'Set Character Chat cutoff here': () => callbacks.onSetCutoff?.(mesId),
        'Archive passage': () => actions.onArchive?.(mesId),
    };
    return passageMenuLabels({ blank: api.isBlankStory() }).map((label) => menuItem(label, run[label]));
}

function togglePassageMenu(mesId, anchor) {
    if (menu && isFloatOpen(menu)) {
        closePassageMenu();
        return;
    }
    const items = passageMenuItems(mesId);
    if (!items.length) return;
    menu ??= floatRoot('sbstory-passage-menu', { role: 'menu', 'aria-label': 'Passage actions' });
    menu.replaceChildren(...items);
    menu.onkeydown = (event) => {
        const list = [...menu.querySelectorAll('[role="menuitem"]')];
        const at = list.indexOf(document.activeElement);
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            const next = event.key === 'ArrowDown' ? (at + 1) % list.length : (at - 1 + list.length) % list.length;
            list[next]?.focus();
        }
    };
    showFloat(menu);
    const rect = (anchor ?? bar)?.getBoundingClientRect();
    if (rect) placeFixed(menu, rect, { prefer: 'below', align: 'end' });
    anchor?.setAttribute('aria-expanded', 'true');
    stopMenuDismiss = onDismiss(menu, () => closePassageMenu(), { anchors: [anchor].filter(Boolean) });
    items[0]?.focus({ preventScroll: true });
}

export function closePassageMenu() {
    stopMenuDismiss?.();
    stopMenuDismiss = null;
    if (menu && isFloatOpen(menu)) hideFloat(menu);
    bar?.querySelector('.sbstory-passage-more')?.setAttribute('aria-expanded', 'false');
}

function fromEvent(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (!target || target.closest('.sbstory-passage-bar, .sbstory-refine')) return null;
    return target.closest('#chat .mes[mesid]');
}

/** Starts listening for hover, focus and taps on passages. Safe to call again. */
export function mountVariations() {
    if (listeners) return;
    listeners = new AbortController();
    const { signal } = listeners;
    globalThis.addEventListener?.('sbstory:role-routing-changed', renderRefine, { signal });
    const show = (event) => {
        if (event.type === 'pointerover' && event.pointerType !== 'mouse') return;
        const mesId = eligible(fromEvent(event));
        if (mesId !== null) showPassageBar(mesId);
    };
    document.addEventListener('pointerover', show, { signal, passive: true });
    // Taps open the bar on release: opening it on press moves the passage before the tap lands.
    document.addEventListener('click', show, { signal, passive: true });
    document.addEventListener('focusin', show, { signal });
}

export function unmountVariations() {
    listeners?.abort();
    listeners = null;
    closePassageRefine();
    hidePassageBar();
    menu?.remove();
    menu = null;
}
