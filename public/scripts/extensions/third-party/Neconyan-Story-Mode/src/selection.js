/**
 * The selection toolbar and its diff preview. Shown for a non-empty text selection in a passage of
 * the manuscript or inside the host's own editor; a normal click or tap never summons it.
 *
 * Everything floats on `document.body`, so the toolbar stays clear of clipped message blocks and
 * of the editor. Rewrites run through api.transformSelection, which uses a saved Selection Tools
 * connection when one is bound. Accepted edits of a stored passage go through api.applySelectionEdit,
 * which keeps undo history in memory (never in the message) and moves block cuts by offset, so a
 * passage's metadata never grows with the number of edits.
 */
import * as api from './api.js';
import { TONES } from './core.js';
import { diffStats, diffWords } from './diff.js';
import { button, floatRoot, hideFloat, isFloatOpen, onDismiss, placeFixed, showFloat, viewportRect } from './dom.js';
import { STUDIO_MOUNTS } from './studio.js';
import { mapRenderedRange } from './textmap.js';

/** The actions on the toolbar, in order. `kind` is the transform api.transformSelection runs. */
export const TOOLBAR_PRESETS = Object.freeze([
    Object.freeze({ kind: 'rewrite', label: 'Rewrite', title: 'Rewrite the selection for clarity and flow' }),
    Object.freeze({ kind: 'expand', label: 'Expand', title: 'Expand the selection with more detail' }),
    Object.freeze({ kind: 'compress', label: 'Shorten', title: 'Tighten the selection' }),
    Object.freeze({ kind: 'rephrase', label: 'Rephrase', title: 'Say the same thing in different words' }),
    Object.freeze({ kind: 'show', label: 'Show Don\'t Tell', title: 'Replace told statements with a concrete scene' }),
    Object.freeze({ kind: 'dialogue', label: 'Dialogue Polish', title: 'Make the lines sound spoken and tighten the tags' }),
    Object.freeze({ kind: 'tone', label: 'Tone Shift', title: 'Shift the tone of the selection' }),
    Object.freeze({ kind: 'custom', label: 'Custom', title: 'Change the selection with your own instruction' }),
]);

/** Tone Shift opens the tone chips and Custom opens the instruction box; every other action runs at once. */
export const OPENER_KINDS = Object.freeze(['tone', 'custom']);

const PRESET_BY_KIND = new Map(TOOLBAR_PRESETS.map((preset) => [preset.kind, preset]));
const MAX_VERSIONS = 8;
const NOTICE_MS = 6000;
const TOUCH_SETTLE_MS = 250;
const BODY_CLASS = 'sbstory';

/** One rewrite offered to the reader. Kept for this session only; nothing is stored in the chat. */
export function makeVersion(text, { kind = 'rewrite', instruction = '', tone = '' } = {}) {
    return { text: String(text ?? ''), kind, instruction, tone };
}

/** The version list after another result: newest last, at most `max` kept, oldest dropped. */
export function appendVersion(versions, version, max = MAX_VERSIONS) {
    const out = [...(Array.isArray(versions) ? versions : []), version].filter((item) => item && item.text);
    return out.length > max ? out.slice(out.length - max) : out;
}

/** The version to show after a step of `delta`, wrapping around. */
export function stepVersion(index, delta, count) {
    if (!(count > 0)) return 0;
    return (Math.max(0, Number(index) || 0) + (Number(delta) || 0) + count) % count;
}

/** The words of `version` against the selection: what the reader compares before accepting. */
export function versionDiff(selection, version) {
    return diffWords(String(selection ?? ''), String(version?.text ?? ''));
}

/** The text an Accept writes; empty when the result is blank or repeats the selection unchanged. */
export function acceptedText(version, selection = '') {
    const text = String(version?.text ?? '').trim();
    if (!text || text === String(selection ?? '').trim()) return '';
    return text;
}

/** What Accept does for a surface: the open editor (its own undo) or the stored passage (saved, undoable). */
export function acceptMethod(surface) {
    return surface === 'editor' ? 'editor' : 'message';
}

/** The reader-facing label of a version, for the preview header. */
export function versionLabel(version, index, count) {
    const action = PRESET_BY_KIND.get(version?.kind)?.label ?? 'Rewrite';
    const tone = version?.tone ? ` (${version.tone})` : '';
    return `${action}${tone}${count > 1 ? ` \u00b7 version ${index + 1} of ${count}` : ''}`;
}

/** A copy of a selection that is safe to hand to another module: no DOM nodes, no whole passage. */
export function selectionSnapshot(selection) {
    if (!selection) return null;
    return {
        surface: selection.surface, index: selection.index, start: selection.start, end: selection.end, text: selection.text,
    };
}

// ---------------------------------------------------------------- state

let toolbar = null;
let toolbarChips = new Map();
let toolbarExtra = null;
let toolbarStatus = null;
let toolbarStop = null;
let toolbarUndo = null;
let preview = null;
let notice = null;
let stopToolbarDismiss = null;
let stopPreviewDismiss = null;
let stopNoticeDismiss = null;
let noticeTimer = 0;
let extraKey = null;
let current = null;        // the selection the toolbar is for
let previewSelection = null; // the selection the open preview rewrites
let lastSelection = null;  // the newest stored-passage selection of this chat, kept after the toolbar closes
let opener = null;         // 'tone' | 'custom' | null
let instruction = '';      // the text of the custom instruction box
let statusText = '';
let job = null;            // the running request
let accepting = false;     // an Accept is saving
let versions = [];
let versionIndex = 0;
let previewMode = 'diff';
let listeners = null;
let frame = 0;
let repositionFrame = 0;
let showTimer = 0;
let pointerHeld = false;
let mounted = false;

function coarsePointer() {
    return Boolean(globalThis.matchMedia?.('(pointer: coarse)')?.matches);
}

function isEditorSurface(selection) {
    return selection?.surface === 'editor';
}

function sameTarget(a, b) {
    return Boolean(a && b) && a.surface === b.surface && a.index === b.index && a.start === b.start && a.end === b.end;
}

// ---------------------------------------------------------------- reading the selection

function mesIndex(mes) {
    const index = Number(mes?.getAttribute?.('mesid'));
    return Number.isInteger(index) ? index : -1;
}

/** The selection inside the host editor, in textarea offsets. Null when the caret is collapsed. */
export function readEditorSelection(textarea = document.getElementById('curEditTextarea')) {
    if (!textarea || !textarea.isConnected) return null;
    const start = textarea.selectionStart ?? 0;
    const end = textarea.selectionEnd ?? 0;
    if (end <= start) return null;
    const text = textarea.value.slice(start, end);
    if (!text.trim()) return null;
    return { surface: 'editor', index: mesIndex(textarea.closest('.mes[mesid]')), start, end, text, value: textarea.value, textarea };
}

/**
 * A text selection inside a rendered passage, mapped to offsets in the stored message. Null when the
 * selection is not inside a passage, or falls only on decoration the stored text does not have.
 */
export function readChatSelection(selection = globalThis.getSelection?.()) {
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
    const range = selection.getRangeAt(0);
    if (range.collapsed) return null;
    const origin = range.commonAncestorContainer;
    const root = (origin.nodeType === 1 ? origin : origin.parentElement)?.closest?.('#chat .mes_text');
    if (!root || root.querySelector('#curEditTextarea')) return null;
    const index = mesIndex(root.closest('.mes[mesid]'));
    const message = index >= 0 ? api.ctx()?.chat?.[index] : null;
    const value = String(message?.mes ?? '');
    if (!message || !value.trim()) return null;
    const text = range.toString();
    if (!text.trim()) return null;
    const shown = document.createRange();
    shown.selectNodeContents(root);
    const before = document.createRange();
    before.selectNodeContents(root);
    before.setEnd(range.startContainer, range.startOffset);
    const liveStart = before.toString().length;
    const raw = mapRenderedRange({ raw: value, live: shown.toString() }, liveStart, liveStart + text.length);
    if (!raw) return null;
    return {
        surface: 'chat', index, start: raw.start, end: raw.end, text: value.slice(raw.start, raw.end),
        value, rect: range.getBoundingClientRect(),
    };
}

/** The newest selection the toolbar can act on: the open editor's, otherwise one in a passage. */
export function readSelection() {
    return readEditorSelection() ?? readChatSelection();
}

/** The selection under the reader's cursor right now, for other tools such as the Workshop. */
export function getActiveSelection() {
    return selectionSnapshot(readSelection());
}

/** The newest selected passage of this chat, still available after the toolbar closes. */
export function getLastSelection() {
    return selectionSnapshot(lastSelection);
}

// ---------------------------------------------------------------- placing

/** The rectangle a surface is placed beside. */
function anchorFor(selection) {
    if (!selection) return null;
    if (isEditorSurface(selection)) {
        return editorAnchor(selection.textarea, selection.start, selection.end);
    }
    return selection.rect ?? null;
}

function viewportCenter() {
    const view = viewportRect();
    const x = view.left + view.width / 2;
    const y = view.top + view.height / 2;
    return { left: x - 1, right: x + 1, top: y - 1, bottom: y + 1, width: 2, height: 2 };
}

/**
 * The box of the editor's selection, measured with a hidden copy of the textarea's text and styles.
 * A selection scrolled out of the editor's view anchors at the edge it would appear from.
 */
export function editorAnchor(textarea, start, end) {
    const box = textarea.getBoundingClientRect();
    const style = getComputedStyle(textarea);
    const mirror = document.createElement('div');
    mirror.className = 'sbstory-mirror';
    mirror.setAttribute('aria-hidden', 'true');
    for (const key of ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'letterSpacing', 'textTransform', 'lineHeight', 'tabSize', 'paddingLeft', 'paddingTop', 'borderLeftWidth', 'borderTopWidth', 'boxSizing']) {
        mirror.style[key] = style[key];
    }
    mirror.style.width = `${box.width}px`;
    const mark = document.createElement('span');
    mark.textContent = textarea.value.slice(start, end);
    mirror.append(document.createTextNode(textarea.value.slice(0, start)), mark);
    document.body.append(mirror);
    try {
        const inner = mark.getBoundingClientRect();
        const outer = mirror.getBoundingClientRect();
        const borderTop = Number.parseFloat(style.borderTopWidth) || 0;
        const borderLeft = Number.parseFloat(style.borderLeftWidth) || 0;
        const left = box.left + borderLeft + inner.left - outer.left;
        const top = box.top + borderTop + inner.top - outer.top - (textarea.scrollTop || 0);
        const shownTop = Math.min(Math.max(top, box.top + borderTop), Math.max(box.top + borderTop, box.bottom - inner.height));
        return { left, top: shownTop, right: left + inner.width, bottom: shownTop + inner.height, width: inner.width, height: inner.height };
    } finally {
        mirror.remove();
    }
}

/** Bottom edge of the studio header, which floating surfaces must stay below. */
export function studioChromeBottom() {
    const header = document.getElementById(STUDIO_MOUNTS.header);
    if (!header || header.hidden) return 0;
    const rect = header.getBoundingClientRect();
    return rect.height > 0 ? rect.bottom : 0;
}

function placeToolbar() {
    if (!current) return;
    placeFixed(toolbar, anchorFor(current) ?? viewportCenter(), { prefer: 'above', align: 'center', gap: 8, margin: 8, minTop: studioChromeBottom() });
}

function placePreview() {
    const anchor = anchorFor(current) ?? previewSelection?.rect ?? viewportCenter();
    placeFixed(preview, belowToolbar(anchor), { prefer: 'below', align: 'center', gap: 8, margin: 8, minTop: studioChromeBottom() });
}

/** A toolbar that had to drop below the selection pushes the preview down with it, so neither covers the other. */
function belowToolbar(anchor) {
    if (!isFloatOpen(toolbar)) return anchor;
    const bar = toolbar.getBoundingClientRect();
    if (bar.height <= 0 || bar.top < anchor.bottom) return anchor;
    return { left: anchor.left, right: anchor.right, width: anchor.width, top: anchor.top, bottom: bar.bottom, height: bar.bottom - anchor.top };
}

/** Keeps the open surfaces beside the selection while the page, the keyboard or the pinch zoom moves. */
function reposition() {
    if (repositionFrame) return;
    repositionFrame = requestAnimationFrame(() => {
        repositionFrame = 0;
        if (!mounted) return;
        // A passage's selection box moves with the page; read it again rather than keep the old one.
        if (current && !isEditorSurface(current)) {
            const live = readChatSelection();
            if (live && sameTarget(live, current)) current.rect = live.rect;
            if (previewSelection && live && sameTarget(live, previewSelection)) previewSelection.rect = live.rect;
        }
        if (isFloatOpen(toolbar)) placeToolbar();
        if (isFloatOpen(preview)) placePreview();
    });
}

// ---------------------------------------------------------------- toolbar

function chip(label, options) {
    return button(label, { className: 'sbstory-tool', ...options });
}

function buildToolbar() {
    toolbar = floatRoot('sbstory-toolbar', { role: 'toolbar', 'aria-label': 'Change the selected text' });
    // A press on the toolbar must not move focus or clear the selection it acts on.
    toolbar.addEventListener('pointerdown', (event) => {
        if (event.target instanceof Element && event.target.closest('input, textarea')) return;
        event.preventDefault();
    });
    toolbar.addEventListener('keydown', (event) => event.stopPropagation());
    const row = document.createElement('div');
    row.className = 'sbstory-toolbar-row';
    for (const preset of TOOLBAR_PRESETS) {
        const node = chip(preset.label, {
            title: preset.title, pressed: false,
            onClick: () => (OPENER_KINDS.includes(preset.kind) ? toggleOpener(preset.kind) : void run(preset.kind)),
        });
        toolbarChips.set(preset.kind, node);
        row.append(node);
    }
    toolbarExtra = document.createElement('div');
    toolbarExtra.className = 'sbstory-toolbar-extra';
    toolbarStatus = document.createElement('span');
    toolbarStatus.className = 'sbstory-tstatus';
    toolbarStatus.setAttribute('role', 'status');
    toolbarUndo = button('Undo', { title: 'Put the last replaced passage back', className: 'sbstory-undo', onClick: () => void undoLast() });
    toolbarStop = button('Stop', { title: 'Stop waiting for the rewrite', className: 'sbstory-stop', onClick: cancel });
    const foot = document.createElement('div');
    foot.className = 'sbstory-toolbar-foot';
    foot.append(toolbarStatus, toolbarUndo, toolbarStop);
    toolbar.append(row, toolbarExtra, foot);
}

function renderToolbar() {
    if (!toolbar) return;
    const running = job !== null;
    const waiting = !running && api.isBusy();
    for (const [kind, node] of toolbarChips) {
        node.setAttribute('aria-pressed', String(kind === opener));
        node.disabled = running || waiting;
    }
    if (extraKey !== (opener ?? '')) {
        extraKey = opener ?? '';
        toolbarExtra.replaceChildren();
        renderExtra();
    }
    toolbarStatus.textContent = running ? `Working on the ${job.label.toLowerCase()}...` : (waiting ? 'Wait for the current reply to finish.' : statusText);
    toolbarStop.hidden = !running;
    toolbarUndo.hidden = !(current && !isEditorSurface(current) && !running && !waiting && Boolean(api.canUndoSelectionEdit?.()));
}

/** The row under the chips: tone chips for Tone Shift, the instruction box for Custom. */
function renderExtra() {
    if (opener === 'tone') {
        const wrap = document.createElement('div');
        wrap.className = 'sbstory-tone-chips';
        for (const tone of TONES) {
            wrap.append(chip(tone, { className: 'sbstory-tone-chip', title: `Shift the tone to ${tone}`, onClick: () => void run('tone', { tone }) }));
        }
        toolbarExtra.append(wrap);
    } else if (opener === 'custom') {
        const wrap = document.createElement('div');
        wrap.className = 'sbstory-custom-instruction';
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'sbstory-instruction';
        input.placeholder = 'What should change?';
        input.setAttribute('aria-label', 'Instruction for the selected text');
        input.setAttribute('data-i18n-ignore', '');
        input.value = instruction;
        input.addEventListener('input', () => { instruction = input.value; });
        input.addEventListener('keydown', (event) => {
            event.stopPropagation();
            if (event.key === 'Enter') {
                event.preventDefault();
                void run('custom', { instruction: input.value });
            }
        });
        const apply = chip('Apply', { title: 'Rewrite the selection with this instruction', onClick: () => void run('custom', { instruction: input.value }) });
        wrap.append(input, apply);
        toolbarExtra.append(wrap);
    }
    toolbarExtra.hidden = opener === null;
}

function toggleOpener(kind) {
    opener = opener === kind ? null : kind;
    renderToolbar();
    placeToolbar();
    if (opener === 'custom') toolbarExtra.querySelector('input')?.focus({ preventScroll: true });
}

function hideToolbar() {
    if (isFloatOpen(toolbar)) hideFloat(toolbar);
    stopToolbarDismiss?.();
    stopToolbarDismiss = null;
    current = null;
    opener = null;
    statusText = '';
}

function dismissToolbar() {
    if (job) return;
    hideToolbar();
}

function showToolbar() {
    const wasOpen = isFloatOpen(toolbar);
    renderToolbar();
    showFloat(toolbar);
    placeToolbar();
    if (!wasOpen) {
        stopToolbarDismiss?.();
        stopToolbarDismiss = onDismiss(toolbar, dismissToolbar, { anchors: [preview, notice] });
    }
}

/** Looks at the selection again and shows, moves or hides the toolbar. */
export function refreshToolbar() {
    frame = 0;
    if (!mounted) return;
    if (!document.body.classList.contains(BODY_CLASS)) {
        hideToolbar();
        return;
    }
    if (job) {
        // The rewrite keeps its target; the toolbar only follows it.
        const live = readSelection();
        if (live && sameTarget(live, job.selection)) current = live;
        if (isFloatOpen(toolbar)) placeToolbar();
        return;
    }
    const live = readSelection();
    const typing = !live && Boolean(current) && toolbar.contains(document.activeElement);
    if (!live && !typing) {
        hideToolbar();
        return;
    }
    if (!live) {
        placeToolbar();
        return;
    }
    if (sameTarget(live, current) && toolbar.contains(document.activeElement)) {
        placeToolbar();
        return;
    }
    if (!sameTarget(live, current)) {
        versions = [];
        versionIndex = 0;
        opener = null;
        statusText = '';
    }
    current = live;
    if (!isEditorSurface(live)) lastSelection = { ...selectionSnapshot(live), rect: live.rect };
    showToolbar();
}

function schedule(delay = 0) {
    if (!mounted) return;
    if (frame) cancelAnimationFrame(frame);
    if (showTimer) clearTimeout(showTimer);
    if (pointerHeld) return;
    if (delay > 0) {
        showTimer = setTimeout(() => {
            showTimer = 0;
            schedule(0);
        }, delay);
        return;
    }
    frame = requestAnimationFrame(refreshToolbar);
}

// ---------------------------------------------------------------- running a rewrite

/**
 * Rewrites the current selection with `kind`. Tone Shift takes `tone`, Custom takes `instruction`.
 * The result opens in the preview as a new version; a second run adds an alternative.
 */
export async function run(kind, { tone = '', instruction: text = instruction } = {}) {
    const selection = current;
    if (job || !selection || !PRESET_BY_KIND.has(kind)) return;
    const params = {
        kind,
        instruction: kind === 'custom' ? String(text ?? '').trim() : '',
        tone: kind === 'tone' ? String(tone ?? '') : '',
    };
    if (kind === 'custom' && !params.instruction) {
        statusText = 'Write an instruction first.';
        renderToolbar();
        return;
    }
    if (kind === 'tone' && !TONES.includes(params.tone)) return;
    const request = {
        controller: new AbortController(),
        selection: { ...selection },
        params,
        label: `${PRESET_BY_KIND.get(kind).label}${params.tone ? ` (${params.tone})` : ''}`,
    };
    job = request;
    opener = null;
    statusText = '';
    api.setTransformBusy(true);
    renderToolbar();
    placeToolbar();
    try {
        const result = await api.transformSelection({
            ...params, value: selection.value, start: selection.start, end: selection.end, signal: request.controller.signal,
        });
        if (job !== request) return;
        const version = makeVersion(result, params);
        if (!version.text) {
            statusText = 'Nothing came back. Try again.';
        } else {
            versions = appendVersion(versions, version);
            versionIndex = versions.length - 1;
            previewSelection = { ...selection, rect: selection.rect ?? null };
            openPreview();
        }
    } catch (error) {
        if (job === request) {
            statusText = request.controller.signal.aborted ? 'Stopped. No text was replaced.' : (error?.message?.trim() || 'The rewrite failed. Try again.');
        }
    } finally {
        if (job === request) {
            job = null;
            api.setTransformBusy(false);
            if (isFloatOpen(toolbar)) showToolbar();
            if (isFloatOpen(preview)) placePreview();
        }
    }
}

/** Stops the running rewrite and closes the preview. No text is replaced. */
export function cancel() {
    const request = job;
    job = null;
    request?.controller.abort();
    if (request) api.setTransformBusy(false);
    dismissPreview();
    statusText = request ? 'Stopped. No text was replaced.' : statusText;
    if (isFloatOpen(toolbar)) showToolbar();
}

async function undoLast() {
    try {
        const change = await api.undoSelectionEdit();
        statusText = change ? 'The passage is back as it was.' : 'The passage changed since; there is nothing to undo.';
    } catch (error) {
        statusText = `${error?.message?.trim() || 'The undo was not saved.'} The passage keeps the rewrite.`;
        if (!isFloatOpen(toolbar)) api.toast('error', statusText);
    }
    if (isFloatOpen(toolbar)) showToolbar();
}

// ---------------------------------------------------------------- the preview

function renderPreviewBody() {
    const version = versions[versionIndex];
    const body = preview.querySelector('.sbstory-diff-body');
    body.replaceChildren();
    if (!version) return;
    if (previewMode === 'clean') {
        body.classList.add('sbstory-diff-clean');
        body.append(document.createTextNode(version.text));
        return;
    }
    body.classList.remove('sbstory-diff-clean');
    let previous = 'same';
    for (const segment of versionDiff(previewSelection?.text, version)) {
        if (segment.type === 'same') body.append(document.createTextNode(segment.text));
        else {
            const mark = Object.assign(document.createElement(segment.type === 'del' ? 'del' : 'ins'), { textContent: segment.text });
            // A removal and its replacement side by side get a small gap so they never read as one word.
            if (previous !== 'same' && previous !== segment.type) mark.className = 'sbstory-diff-joined';
            body.append(mark);
        }
        previous = segment.type;
    }
}

function renderPreview() {
    const version = versions[versionIndex];
    const count = versions.length;
    preview.querySelector('.sbstory-diff-title').textContent = versionLabel(version, versionIndex, count);
    const stats = diffStats(versionDiff(previewSelection?.text, version));
    preview.querySelector('.sbstory-diff-stats').textContent = `${stats.added} added, ${stats.removed} removed`;
    const counter = preview.querySelector('.sbstory-diff-count');
    counter.textContent = `${versionIndex + 1} / ${count}`;
    counter.hidden = count < 2;
    preview.querySelector('[data-sbstory-version="prev"]').disabled = count < 2;
    preview.querySelector('[data-sbstory-version="next"]').disabled = count < 2;
    const toggle = preview.querySelector('.sbstory-diff-toggle');
    toggle.textContent = previewMode === 'diff' ? 'Show clean text' : 'Show changes';
    toggle.hidden = count > 0 && stats.added + stats.removed === 0 && previewMode === 'diff';
    renderPreviewBody();
}

function buildPreview() {
    preview = floatRoot('sbstory-diff', { role: 'dialog', 'aria-label': 'Rewrite preview' });
    preview.addEventListener('pointerdown', (event) => event.preventDefault());
    preview.addEventListener('keydown', (event) => event.stopPropagation());
    const head = document.createElement('div');
    head.className = 'sbstory-diff-head';
    head.append(
        Object.assign(document.createElement('strong'), { className: 'sbstory-diff-title' }),
        Object.assign(document.createElement('span'), { className: 'sbstory-diff-stats' }),
    );
    const tools = document.createElement('div');
    tools.className = 'sbstory-diff-tools';
    tools.append(
        button('Previous version', { className: 'sbstory-diff-prev', onClick: () => cycleVersion(-1), attrs: { 'data-sbstory-version': 'prev' } }),
        Object.assign(document.createElement('span'), { className: 'sbstory-diff-count' }),
        button('Next version', { className: 'sbstory-diff-next', onClick: () => cycleVersion(1), attrs: { 'data-sbstory-version': 'next' } }),
        button('Show clean text', { className: 'sbstory-diff-toggle', onClick: () => { previewMode = previewMode === 'diff' ? 'clean' : 'diff'; renderPreview(); placePreview(); } }),
    );
    const body = document.createElement('div');
    body.className = 'sbstory-diff-body';
    const actions = document.createElement('div');
    actions.className = 'sbstory-diff-actions';
    actions.append(
        button('Try Again', { title: 'Write another version of the same selection', className: 'sbstory-diff-again', onClick: () => void retry() }),
        button('Cancel', { className: 'sbstory-diff-cancel', onClick: dismissPreview }),
        button('Accept', { title: 'Replace the selection with this version', className: 'sbstory-diff-accept', onClick: () => void accept() }),
    );
    preview.append(head, tools, body, actions);
}

/** Moves through the alternative versions. */
export function cycleVersion(delta) {
    versionIndex = stepVersion(versionIndex, delta, versions.length);
    previewMode = 'diff';
    renderPreview();
    placePreview();
}

/** Writes another version of the same selection with the same action and opens it in the preview. */
export async function retry() {
    const last = versions[versionIndex];
    if (job || !previewSelection || !last) return;
    current = { ...previewSelection, rect: previewSelection.rect ?? undefined };
    await run(last.kind, { tone: last.tone, instruction: last.instruction });
}

function openPreview() {
    const wasOpen = isFloatOpen(preview);
    renderPreview();
    showFloat(preview);
    placePreview();
    if (!wasOpen) {
        stopPreviewDismiss?.();
        stopPreviewDismiss = onDismiss(preview, dismissPreview, { anchors: [toolbar, notice] });
    }
}

/** Closes the preview without changing any text. The versions stay for the same selection. */
export function dismissPreview() {
    if (!preview) return;
    hideFloat(preview);
    stopPreviewDismiss?.();
    stopPreviewDismiss = null;
}

/** Replaces the selection with the shown version. Stored passages keep an in-memory undo. */
export async function accept() {
    const version = versions[versionIndex];
    const target = previewSelection;
    const text = acceptedText(version, target?.text);
    if (!target || !text) return;
    if (acceptMethod(target.surface) === 'editor') {
        const textarea = document.getElementById('curEditTextarea');
        if (!textarea || textarea.value !== target.value) {
            statusText = 'The passage changed while you worked. Select it again.';
            dismissPreview();
            showToolbar();
            return;
        }
        textarea.focus({ preventScroll: true });
        textarea.setSelectionRange(target.start, target.end);
        const inserted = document.execCommand('insertText', false, text);
        if (!inserted) {
            // The editor's own history still records a typed change.
            textarea.setRangeText(text, target.start, target.end, 'end');
            textarea.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
        }
        dismissPreview();
        versions = [];
        versionIndex = 0;
        instruction = '';
        refreshToolbar();
        return;
    }
    if (accepting) return;
    accepting = true;
    let change;
    try {
        change = await api.applySelectionEdit({ index: target.index, start: target.start, end: target.end, replacement: text, expected: target.text });
    } catch (error) {
        // The passage is already back as it was; the preview stays so Accept can be tried again.
        statusText = `${error?.message?.trim() || 'The change was not saved.'} The passage is unchanged.`;
        if (current) showToolbar();
        else api.toast('error', statusText);
        return;
    } finally {
        accepting = false;
    }
    if (!change) {
        statusText = 'The passage changed while you worked. Select it again.';
        dismissPreview();
        showToolbar();
        return;
    }
    dismissPreview();
    versions = [];
    versionIndex = 0;
    instruction = '';
    lastSelection = null;
    hideToolbar();
    showNotice(target);
}

/** A short confirmation beside the edited passage, with the way back. */
function showNotice(target) {
    notice.querySelector('.sbstory-notice-text').textContent = 'Replaced.';
    notice.querySelector('.sbstory-notice-undo').hidden = !api.canUndoSelectionEdit?.();
    showFloat(notice);
    placeFixed(notice, target.rect ?? viewportCenter(), { prefer: 'below', align: 'center', gap: 8, margin: 8, minTop: studioChromeBottom() });
    stopNoticeDismiss?.();
    stopNoticeDismiss = onDismiss(notice, hideNotice, { anchors: [toolbar] });
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(hideNotice, NOTICE_MS);
}

function hideNotice() {
    clearTimeout(noticeTimer);
    noticeTimer = 0;
    if (isFloatOpen(notice)) hideFloat(notice);
    stopNoticeDismiss?.();
    stopNoticeDismiss = null;
}

function buildNotice() {
    notice = floatRoot('sbstory-notice', { role: 'status' });
    notice.append(
        Object.assign(document.createElement('span'), { className: 'sbstory-notice-text' }),
        button('Undo', { title: 'Put the passage back as it was', className: 'sbstory-notice-undo', onClick: () => { hideNotice(); void undoLast(); } }),
    );
}

// ---------------------------------------------------------------- lifecycle

/** Starts watching selections. Safe to call more than once. */
export function mount() {
    if (mounted) return;
    mounted = true;
    buildToolbar();
    buildPreview();
    buildNotice();
    listeners = new AbortController();
    const { signal } = listeners;
    const settle = () => schedule(coarsePointer() ? TOUCH_SETTLE_MS : 0);
    document.addEventListener('selectionchange', settle, { signal });
    for (const type of ['mouseup', 'touchend', 'keyup', 'select']) {
        document.addEventListener(type, settle, { capture: true, passive: type !== 'keyup', signal });
    }
    // While a pointer is down the reader may still be dragging a selection handle.
    document.addEventListener('pointerdown', (event) => {
        if (event.target instanceof Node && toolbar.contains(event.target)) return;
        pointerHeld = true;
    }, { capture: true, signal });
    for (const type of ['pointerup', 'pointercancel']) {
        document.addEventListener(type, () => {
            pointerHeld = false;
            settle();
        }, { capture: true, signal });
    }
    document.addEventListener('scroll', reposition, { capture: true, passive: true, signal });
    globalThis.visualViewport?.addEventListener('resize', reposition, { signal });
    globalThis.visualViewport?.addEventListener('scroll', reposition, { signal });
    globalThis.addEventListener?.('resize', reposition, { signal });
}

/** Follows Story Mode being on or off for the chat. */
export function applyState(enabled) {
    if (!mounted) return;
    if (!enabled) {
        cancel();
        hideToolbar();
        hideNotice();
        lastSelection = null;
    } else {
        schedule();
    }
}

/** Another chat is open: forget this chat's selection, versions and running rewrite. */
export function reset() {
    cancel();
    hideToolbar();
    hideNotice();
    lastSelection = null;
    versions = [];
    versionIndex = 0;
    previewSelection = null;
    instruction = '';
}

/** Removes the surfaces and stops listening. */
export function unmount() {
    if (!mounted) return;
    reset();
    listeners?.abort();
    listeners = null;
    cancelAnimationFrame(frame);
    frame = 0;
    cancelAnimationFrame(repositionFrame);
    repositionFrame = 0;
    clearTimeout(showTimer);
    showTimer = 0;
    toolbar?.remove();
    preview?.remove();
    notice?.remove();
    toolbar = null;
    preview = null;
    notice = null;
    toolbarChips = new Map();
    mounted = false;
}
