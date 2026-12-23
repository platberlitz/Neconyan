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
import { POV_OPTIONS, TONES } from './core.js';
import { diffStats, diffWords, renderDiffSegments } from './diff.js';
import { button, floatRoot, hideFloat, isFloatOpen, onDismiss, placeFixed, showFloat, viewportRect } from './dom.js';
import { STUDIO_MOUNTS } from './studio.js';
import { mapRenderedRange } from './textmap.js';

const preset = (kind, label, title) => Object.freeze({ kind, label, title });

/**
 * The primary row of the toolbar, in order. `kind` is the transform api.transformSelection runs;
 * More is not a transform: it opens the grouped popover of MORE_GROUPS.
 */
export const TOOLBAR_PRESETS = Object.freeze([
    preset('rewrite', 'Rewrite', 'Rewrite the selection for clarity and flow'),
    preset('expand', 'Expand', 'Expand the selection with more detail'),
    preset('compress', 'Shorten', 'Tighten the selection'),
    preset('show', 'Show Don\'t Tell', 'Replace told statements with a concrete scene'),
    preset('tone', 'Tone Shift', 'Shift the tone of the selection'),
    preset('more', 'More', 'More ways to change the selection'),
    preset('custom', 'Custom', 'Change the selection with your own instruction'),
]);

/** The More popover, grouped. POV Shift opens its point-of-view choices; the rest run at once. */
export const MORE_GROUPS = Object.freeze([
    Object.freeze({
        id: 'craft',
        label: 'Craft & Perspective',
        presets: Object.freeze([
            preset('dialogue', 'Dialogue Polish', 'Make the lines sound spoken and tighten the tags'),
            preset('sensory', 'Sensory Detail', 'Add sound, smell, touch and light to the selection'),
            preset('pov', 'POV Shift', 'Retell the selection from another point of view'),
            preset('thoughts', 'Add inner thoughts', 'Add what the point-of-view character is thinking'),
            preset('emotion', 'Show more emotion', 'Bring out the feeling through reactions and body language'),
            preset('todialogue', 'Convert to dialogue', 'Turn the narrated exchange into spoken lines'),
        ]),
    }),
    Object.freeze({
        id: 'line',
        label: 'Line Edit & Cleanup',
        presets: Object.freeze([
            preset('grammar', 'Fix grammar', 'Fix grammar, spelling and punctuation only'),
            preset('active', 'Passive to active', 'Rewrite passive sentences in the active voice'),
            preset('words', 'Use different words', 'Swap repeated or flat words for sharper ones'),
            preset('transitions', 'Fix transitions', 'Smooth how each sentence leads into the next'),
            preset('llmisms', 'Remove LLM-isms', 'Cut stock phrases and machine-sounding habits'),
            preset('rephrase', 'Rephrase', 'Say the same thing in different words'),
        ]),
    }),
]);

/** Every action that runs a rewrite: the primary row without More, then the More groups. */
export const SELECTION_PRESETS = Object.freeze([
    ...TOOLBAR_PRESETS.filter((item) => item.kind !== 'more'),
    ...MORE_GROUPS.flatMap((group) => group.presets),
]);

/** Tone Shift opens the tone chips and Custom opens the instruction box; every other action runs at once. */
export const OPENER_KINDS = Object.freeze(['tone', 'custom']);

const PRESET_BY_KIND = new Map(SELECTION_PRESETS.map((item) => [item.kind, item]));
const CHARACTER_POV = 'Character perspective';
const COPY_FEEDBACK_MS = 1600;

let sendToWorkshop = null;
let addToCast = null;

/**
 * Lets another module take the selection to the Workshop. The toolbar shows Send to Workshop only
 * while a handler is registered; it receives `{ text, mesId, range: { start, end } }`. `onAddToCast`
 * takes a selected name; More offers Add to cast while it is set.
 */
export function registerSelectionCallbacks({ onSendToWorkshop = null, onAddToCast = null } = {}) {
    sendToWorkshop = typeof onSendToWorkshop === 'function' ? onSendToWorkshop : null;
    addToCast = typeof onAddToCast === 'function' ? onAddToCast : null;
    if (toolbarWorkshop) toolbarWorkshop.hidden = !sendToWorkshop;
}

/** The parameters a rewrite of `kind` sends: Tone Shift a tone, POV Shift a view (and a character), Custom its instruction. */
export function transformParams(kind, { tone = '', instruction = '' } = {}) {
    const takesTone = kind === 'tone' || kind === 'pov';
    const text = String(instruction ?? '').trim();
    const shownTone = takesTone ? String(tone ?? '') : '';
    return {
        kind,
        instruction: kind === 'custom' || (kind === 'pov' && shownTone === CHARACTER_POV) ? text : '',
        tone: shownTone,
    };
}

/** What Send to Workshop hands over: the selected text, its passage and its offsets in that passage. */
export function workshopPayload(selection) {
    if (!selection?.text) return null;
    return { text: selection.text, mesId: selection.index, range: { start: selection.start, end: selection.end } };
}

/** A selection as a name for Add to cast: one short line without the punctuation around it, or '' when it isn't one. */
export function selectedName(text) {
    const name = String(text ?? '').trim().replace(/^[^\p{L}\p{N}]+/u, '').replace(/(?:['\u2019]s)?[^\p{L}\p{N}\p{M}.]*$/u, '').replace(/[.,]+$/u, '');
    return name && !/[\r\n]/.test(name) && name.length <= MAX_NAME_LENGTH && name.split(/\s+/u).length <= MAX_NAME_WORDS ? name : '';
}

const MAX_NAME_LENGTH = 60;
const MAX_NAME_WORDS = 6;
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

/** Disabled state and status text shared by the rewrite toolbar and preview's Try Again control. */
export function rewriteControlState({ running = false, saving = false, label = '', waiting = false, available = true, reason = '', statusText: message = '' } = {}) {
    const isSaving = Boolean(running && saving);
    const disabled = Boolean(running || isSaving || waiting || !available);
    let status = '';
    if (isSaving) status = 'Waiting for the story to save...';
    else if (running) status = `Working on the ${String(label || 'rewrite').toLowerCase()}...`;
    else status = reason || (waiting ? 'Wait for the current reply to finish.' : String(message ?? ''));
    return { disabled, status };
}

// ---------------------------------------------------------------- state

let toolbar = null;
let toolbarChips = new Map();
let toolbarExtra = null;
let toolbarStatus = null;
let toolbarStop = null;
let toolbarUndo = null;
let toolbarWorkshop = null;
let more = null;           // the grouped More popover
let stopMoreDismiss = null;
let povOpen = false;       // POV Shift shows its choices inside More
let povCharacter = false;  // Character perspective shows the name box
let povName = '';
let copyTimer = 0;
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
let lastToolbarStatus = '';
let previewStatus = '';
let lastPreviewStatus = '';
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
    const selection = { surface: 'editor', index: mesIndex(textarea.closest('.mes[mesid]')), start, end, text, value: textarea.value, textarea };
    return { ...selection, target: api.captureRewriteTarget(selection) };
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
        target: api.captureRewriteTarget({ surface: 'chat', index, start: raw.start, end: raw.end, value }),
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
        placeMore();
        if (isFloatOpen(preview)) placePreview();
    });
}

// ---------------------------------------------------------------- toolbar

function chip(label, options) {
    return button(label, { className: 'sbstory-tool', ...options });
}

function buildToolbar() {
    lastToolbarStatus = '';
    toolbar = floatRoot('sbstory-toolbar', { role: 'toolbar', 'aria-label': 'Change the selected text' });
    // A press on the toolbar must not move focus or clear the selection it acts on.
    toolbar.addEventListener('pointerdown', (event) => {
        if (event.target instanceof Element && event.target.closest('input, textarea')) return;
        event.preventDefault();
    });
    toolbar.addEventListener('keydown', (event) => event.stopPropagation());
    const row = document.createElement('div');
    row.className = 'sbstory-toolbar-row';
    for (const item of TOOLBAR_PRESETS) {
        const node = chip(item.label, {
            title: item.title, pressed: false,
            onClick: () => {
                if (item.kind === 'more') toggleMore();
                else if (OPENER_KINDS.includes(item.kind)) toggleOpener(item.kind);
                else void run(item.kind);
            },
            attrs: item.kind === 'more' ? { 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'data-sbstory-more': '' } : undefined,
        });
        toolbarChips.set(item.kind, node);
        row.append(node);
    }
    toolbarExtra = document.createElement('div');
    toolbarExtra.className = 'sbstory-toolbar-extra';
    toolbarStatus = document.createElement('span');
    toolbarStatus.className = 'sbstory-tstatus';
    toolbarStatus.id = 'sbstory-selection-status';
    toolbarStatus.setAttribute('role', 'status');
    toolbarUndo = button('Undo', { title: 'Put the last replaced passage back', className: 'sbstory-undo', onClick: () => void undoLast() });
    toolbarStop = button('Stop', { title: 'Stop waiting for the rewrite', className: 'sbstory-stop', onClick: cancel });
    toolbarWorkshop = button('Send to Workshop', { title: 'Work on the selection in the Workshop', className: 'sbstory-send-workshop', onClick: sendSelectionToWorkshop });
    toolbarWorkshop.hidden = !sendToWorkshop;
    const foot = document.createElement('div');
    foot.className = 'sbstory-toolbar-foot';
    foot.append(toolbarStatus, toolbarWorkshop, toolbarUndo, toolbarStop);
    toolbar.append(row, toolbarExtra, foot);
}

function sendSelectionToWorkshop() {
    const payload = workshopPayload(current);
    if (!payload || !sendToWorkshop || job) return;
    closeMore();
    hideToolbar();
    try {
        void Promise.resolve(sendToWorkshop(payload)).catch((error) => api.toast('error', error?.message || 'The Workshop could not open the selection.'));
    } catch (error) {
        api.toast('error', error?.message || 'The Workshop could not open the selection.');
    }
}

// ---------------------------------------------------------------- the More popover

function moreChip() {
    return toolbarChips.get('more') ?? null;
}

function ownsFocus() {
    const active = document.activeElement;
    return Boolean(active) && (toolbar?.contains(active) || more?.contains(active));
}

function buildMore() {
    more = floatRoot('sbstory-more', { role: 'dialog', 'aria-label': 'More ways to change the selection' });
    more.style.position = 'fixed';
    more.addEventListener('pointerdown', (event) => {
        if (event.target instanceof Element && event.target.closest('input, textarea')) return;
        event.preventDefault();
    });
    more.addEventListener('keydown', (event) => event.stopPropagation());
}

function renderMore() {
    if (!more) return;
    const running = job !== null || api.isBusy();
    const groups = MORE_GROUPS.map((group) => {
        const section = document.createElement('section');
        section.className = 'sbstory-more-group';
        section.dataset.sbstoryMoreGroup = group.id;
        const heading = document.createElement('div');
        heading.className = 'sbstory-more-heading';
        heading.id = `sbstory-more-${group.id}`;
        heading.setAttribute('role', 'heading');
        heading.setAttribute('aria-level', '3');
        heading.textContent = group.label;
        section.setAttribute('aria-labelledby', heading.id);
        const items = document.createElement('div');
        items.className = 'sbstory-more-items';
        for (const item of group.presets) {
            const isPov = item.kind === 'pov';
            const node = chip(item.label, {
                className: 'sbstory-tool sbstory-more-item',
                title: item.title,
                pressed: isPov ? povOpen : undefined,
                disabled: running,
                onClick: () => (isPov ? togglePov() : runFromMore(item.kind)),
                attrs: { 'data-sbstory-kind': item.kind, ...(isPov ? { 'aria-expanded': String(povOpen) } : {}) },
            });
            items.append(node);
            if (isPov && povOpen) items.append(renderPovOptions(running));
        }
        section.append(heading, items);
        return section;
    });
    if (addToCast) groups.push(castGroup());
    more.replaceChildren(...groups);
}

/** Add to cast works on the name itself and sends nothing, so it stays usable while a rewrite runs. */
function castGroup() {
    const name = selectedName(current?.text);
    const section = document.createElement('section');
    section.className = 'sbstory-more-group';
    section.dataset.sbstoryMoreGroup = 'cast';
    section.setAttribute('aria-labelledby', 'sbstory-more-cast');
    const heading = document.createElement('div');
    heading.className = 'sbstory-more-heading';
    heading.id = 'sbstory-more-cast';
    heading.setAttribute('role', 'heading');
    heading.setAttribute('aria-level', '3');
    heading.textContent = 'People';
    const items = document.createElement('div');
    items.className = 'sbstory-more-items';
    items.append(chip('Add to cast', {
        className: 'sbstory-tool sbstory-more-item sbstory-add-to-cast',
        title: name ? 'Give this person a page in the Cast' : 'Select just a name to add that person',
        disabled: !name,
        onClick: () => {
            closeMore();
            hideToolbar();
            void Promise.resolve(addToCast({ name })).catch((error) => api.toast('error', error?.message || 'The Cast did not open. Try again.'));
        },
    }));
    section.append(heading, items);
    return section;
}

function renderPovOptions(running) {
    const wrap = document.createElement('div');
    wrap.className = 'sbstory-pov-options';
    wrap.setAttribute('role', 'group');
    wrap.setAttribute('aria-label', 'Point of view');
    for (const view of POV_OPTIONS) {
        const character = view === CHARACTER_POV;
        wrap.append(chip(view, {
            className: 'sbstory-tool sbstory-pov-option',
            title: character ? 'Retell the selection through one character\'s eyes' : `Retell the selection in ${view.toLowerCase()}`,
            pressed: character ? povCharacter : undefined,
            disabled: running,
            onClick: () => {
                if (!character) {
                    runFromMore('pov', { tone: view });
                    return;
                }
                povCharacter = !povCharacter;
                renderMore();
                placeMore();
                if (povCharacter) more.querySelector('.sbstory-pov-name')?.focus({ preventScroll: true });
            },
        }));
    }
    if (povCharacter) {
        const row = document.createElement('div');
        row.className = 'sbstory-pov-character';
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'sbstory-instruction sbstory-pov-name';
        input.placeholder = 'Which character?';
        input.setAttribute('aria-label', 'Character whose view to use');
        input.setAttribute('data-i18n-ignore', '');
        input.value = povName;
        input.addEventListener('input', () => { povName = input.value; });
        input.addEventListener('keydown', (event) => {
            event.stopPropagation();
            if (event.key === 'Enter') {
                event.preventDefault();
                runFromMore('pov', { tone: CHARACTER_POV, instruction: input.value });
            }
        });
        row.append(input, chip('Apply', {
            title: 'Retell the selection through this character',
            className: 'sbstory-tool sbstory-pov-apply',
            disabled: running,
            onClick: () => runFromMore('pov', { tone: CHARACTER_POV, instruction: input.value }),
        }));
        wrap.append(row);
    }
    return wrap;
}

function togglePov() {
    povOpen = !povOpen;
    if (!povOpen) povCharacter = false;
    renderMore();
    placeMore();
}

function runFromMore(kind, options = {}) {
    closeMore();
    void run(kind, { instruction: '', ...options });
}

function placeMore() {
    const anchor = moreChip();
    if (!more || !isFloatOpen(more) || !anchor) return;
    placeFixed(more, anchor.getBoundingClientRect(), { prefer: 'below', align: 'center', gap: 6, margin: 8, minTop: studioChromeBottom() });
}

function openMore() {
    if (!more || !current || job) return;
    if (opener !== null) {
        opener = null;
        renderToolbar();
    }
    renderMore();
    showFloat(more);
    placeMore();
    moreChip()?.setAttribute('aria-expanded', 'true');
    moreChip()?.setAttribute('aria-pressed', 'true');
    stopMoreDismiss?.();
    stopMoreDismiss = onDismiss(more, closeMore, { anchors: [toolbar] });
}

/** Closes the More popover; its POV choices fold away with it. */
export function closeMore() {
    if (more && isFloatOpen(more)) hideFloat(more);
    stopMoreDismiss?.();
    stopMoreDismiss = null;
    povOpen = false;
    povCharacter = false;
    moreChip()?.setAttribute('aria-expanded', 'false');
    moreChip()?.setAttribute('aria-pressed', 'false');
}

function toggleMore() {
    if (more && isFloatOpen(more)) closeMore();
    else openMore();
}

function renderToolbar() {
    if (!toolbar) return;
    const running = job !== null;
    const waiting = !running && api.isBusy();
    const { available, reason } = api.storyRewriteControls(current?.target);
    const { disabled, status } = rewriteControlState({
        running,
        saving: Boolean(job?.saving),
        label: job?.label ?? '',
        waiting,
        available,
        reason,
        statusText,
    });
    if (running || waiting) closeMore();
    for (const [kind, node] of toolbarChips) {
        node.setAttribute('aria-pressed', String(kind === 'more' ? isFloatOpen(more) : kind === opener));
        node.disabled = disabled;
        node.setAttribute('aria-describedby', toolbarStatus.id);
    }
    if (toolbarWorkshop) {
        toolbarWorkshop.hidden = !sendToWorkshop || api.isBlankStory();
        toolbarWorkshop.disabled = running;
    }
    if (extraKey !== (opener ?? '')) {
        extraKey = opener ?? '';
        toolbarExtra.replaceChildren();
        renderExtra();
    }
    toolbarStop.hidden = !running;
    toolbarUndo.hidden = !(current && !isEditorSurface(current) && !running && !waiting && Boolean(api.canUndoSelectionEdit?.()));
    if (status !== lastToolbarStatus) {
        lastToolbarStatus = status;
        toolbarStatus.textContent = status;
        if (isFloatOpen(toolbar)) {
            placeToolbar();
            if (isFloatOpen(preview)) placePreview();
        }
    }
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
    closeMore();
    opener = opener === kind ? null : kind;
    renderToolbar();
    placeToolbar();
    if (opener === 'custom') toolbarExtra.querySelector('input')?.focus({ preventScroll: true });
}

function hideToolbar() {
    closeMore();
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
        stopToolbarDismiss = onDismiss(toolbar, dismissToolbar, { anchors: [preview, notice, more] });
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
    const typing = !live && Boolean(current) && ownsFocus();
    if (!live && !typing) {
        hideToolbar();
        return;
    }
    if (!live) {
        placeToolbar();
        placeMore();
        return;
    }
    if (sameTarget(live, current) && ownsFocus()) {
        placeToolbar();
        placeMore();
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

/** Keeps open rewrite surfaces in step when a reply or another rewrite starts or finishes. */
export function onBusyChanged() {
    if (!mounted) return;
    if (isFloatOpen(toolbar)) renderToolbar();
    if (isFloatOpen(preview)) syncPreviewControls();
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
export async function run(kind, { tone = '', instruction: text = instruction, selection = current } = {}) {
    if (job || !selection || !PRESET_BY_KIND.has(kind)) return;
    if (!selection.target || !api.storyRewriteControls(selection.target).available) {
        renderToolbar();
        if (isFloatOpen(preview)) syncPreviewControls();
        return;
    }
    if (api.isBusy()) {
        renderToolbar();
        if (isFloatOpen(preview)) syncPreviewControls();
        return;
    }
    const params = transformParams(kind, { tone, instruction: text });
    if (kind === 'custom' && !params.instruction) {
        statusText = 'Write an instruction first.';
        renderToolbar();
        return;
    }
    if (kind === 'tone' && !TONES.includes(params.tone)) return;
    if (kind === 'pov' && !POV_OPTIONS.includes(params.tone)) return;
    closeMore();
    const request = {
        controller: new AbortController(),
        selection: { ...selection },
        params,
        label: `${PRESET_BY_KIND.get(kind).label}${params.tone ? ` (${params.tone})` : ''}`,
    };
    job = request;
    opener = null;
    statusText = '';
    previewStatus = '';
    api.setTransformBusy(true);
    renderToolbar();
    placeToolbar();
    if (isFloatOpen(preview)) syncPreviewControls();
    try {
        const result = await api.transformSelection({
            ...params, value: selection.value, start: selection.start, end: selection.end, target: selection.target, signal: request.controller.signal,
            onSaving: (saving) => {
                if (job !== request) return;
                request.saving = saving;
                renderToolbar();
                placeToolbar();
                if (isFloatOpen(preview)) syncPreviewControls();
            },
        });
        if (job !== request || !api.rewriteTargetCurrent(selection.target)) return;
        const version = makeVersion(result, params);
        if (!version.text) {
            statusText = 'Nothing came back. Try again.';
            if (isFloatOpen(preview)) previewStatus = statusText;
        } else {
            previewStatus = '';
            versions = appendVersion(versions, version);
            versionIndex = versions.length - 1;
            previewSelection = { ...selection, rect: selection.rect ?? null };
            openPreview();
        }
    } catch (error) {
        if (job === request) {
            statusText = request.controller.signal.aborted ? 'Stopped. No text was replaced.' : (error?.message?.trim() || 'The rewrite failed. Try again.');
            if (isFloatOpen(preview)) previewStatus = statusText;
        }
    } finally {
        if (job === request) {
            job = null;
            api.setTransformBusy(false);
            if (isFloatOpen(toolbar)) showToolbar();
            if (isFloatOpen(preview)) {
                syncPreviewControls();
                placePreview();
            }
        }
    }
}

/** Stops the running rewrite and closes the preview. No text is replaced. */
export function cancel(reason = 'user-stop') {
    const request = job;
    job = null;
    request?.controller.abort(typeof reason === 'string' ? reason : 'user-stop');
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
    body.append(renderDiffSegments(versionDiff(previewSelection?.text, version)));
}

/** Writes `text` to the clipboard; falls back to a hidden textarea where the async API is missing or refused. */
export async function copyText(text) {
    const value = String(text ?? '');
    if (!value) return false;
    try {
        if (globalThis.navigator?.clipboard?.writeText) {
            await globalThis.navigator.clipboard.writeText(value);
            return true;
        }
    } catch {
        // Fall through to the selection copy below.
    }
    if (typeof document === 'undefined') return false;
    const area = document.createElement('textarea');
    area.value = value;
    area.setAttribute('readonly', '');
    area.className = 'sbstory-copy-buffer';
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    try {
        return document.execCommand('copy');
    } catch {
        return false;
    } finally {
        area.remove();
    }
}

async function copyVersion(node) {
    const version = versions[versionIndex];
    const label = node?.querySelector('.sbstory-chip-label');
    const copied = await copyText(version?.text);
    if (!label) return;
    label.textContent = copied ? 'Copied' : 'Could not copy';
    node.dataset.sbstoryCopied = String(copied);
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => {
        label.textContent = 'Copy';
        delete node.dataset.sbstoryCopied;
    }, COPY_FEEDBACK_MS);
}

function syncPreviewControls() {
    if (!preview) return;
    const running = job !== null;
    const waiting = !running && api.isBusy();
    const availability = api.storyRewriteControls(previewSelection?.target);
    const { disabled, status } = rewriteControlState({
        running,
        saving: Boolean(job?.saving),
        label: job?.label ?? '',
        waiting,
        available: availability.available,
        reason: availability.reason,
        statusText: previewStatus,
    });
    preview.querySelector('.sbstory-diff-again').disabled = disabled;
    const node = preview.querySelector('.sbstory-diff-availability');
    if (status !== lastPreviewStatus) {
        lastPreviewStatus = status;
        node.textContent = status;
        if (isFloatOpen(preview)) placePreview();
    }
}

function renderPreview() {
    const version = versions[versionIndex];
    const count = versions.length;
    syncPreviewControls();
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
    lastPreviewStatus = '';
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
        button('Copy', { title: 'Copy this version', className: 'sbstory-diff-copy', onClick: (event) => void copyVersion(event.currentTarget) }),
    );
    const body = document.createElement('div');
    body.className = 'sbstory-diff-body';
    const actions = document.createElement('div');
    actions.className = 'sbstory-diff-actions';
    actions.append(
        button('Try Again', { title: 'Write another version of the same selection', className: 'sbstory-diff-again', attrs: { 'aria-describedby': 'sbstory-diff-availability' }, onClick: () => void retry() }),
        button('Cancel', { className: 'sbstory-diff-cancel', onClick: dismissPreview }),
        button('Accept', { title: 'Replace the selection with this version', className: 'sbstory-diff-accept', onClick: () => void accept() }),
    );
    const availability = document.createElement('div');
    availability.className = availability.id = 'sbstory-diff-availability';
    availability.setAttribute('role', 'status');
    preview.append(head, tools, body, actions, availability);
}

/** Moves through the alternative versions. */
export function cycleVersion(delta) {
    versionIndex = stepVersion(versionIndex, delta, versions.length);
    previewMode = 'diff';
    previewStatus = '';
    renderPreview();
    placePreview();
}

/** Writes another version of the same selection with the same action and opens it in the preview. */
export async function retry() {
    const last = versions[versionIndex];
    if (job || !previewSelection || !last) return;
    const selection = { ...previewSelection, rect: previewSelection.rect ?? undefined };
    if (isFloatOpen(toolbar)) current = selection;
    await run(last.kind, { tone: last.tone, instruction: last.instruction, selection });
}

function openPreview() {
    const wasOpen = isFloatOpen(preview);
    previewStatus = '';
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
    previewStatus = '';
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
    if (!api.rewriteTargetCurrent(target.target)) {
        api.toast('info', 'The passage changed. Select it again.');
        return;
    }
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
        change = await api.applySelectionEdit({ index: target.index, start: target.start, end: target.end, replacement: text, expected: target.text, target: target.target });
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
    buildMore();
    buildPreview();
    buildNotice();
    listeners = new AbortController();
    const { signal } = listeners;
    const settle = () => schedule(coarsePointer() ? TOUCH_SETTLE_MS : 0);
    globalThis.addEventListener?.('sbstory:role-routing-changed', () => {
        if (isFloatOpen(toolbar)) renderToolbar();
        if (isFloatOpen(preview)) syncPreviewControls();
    }, { signal });
    document.addEventListener('selectionchange', settle, { signal });
    for (const type of ['mouseup', 'touchend', 'keyup', 'select']) {
        document.addEventListener(type, settle, { capture: true, passive: type !== 'keyup', signal });
    }
    // While a pointer is down the reader may still be dragging a selection handle.
    document.addEventListener('pointerdown', (event) => {
        if (event.target instanceof Node && (toolbar.contains(event.target) || more.contains(event.target))) return;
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
        cancel('source-changed');
        hideToolbar();
        hideNotice();
        lastSelection = null;
    } else {
        schedule();
    }
}

/** Another chat is open: forget this chat's selection, versions and running rewrite. */
export function reset() {
    cancel('source-changed');
    hideToolbar();
    hideNotice();
    lastSelection = null;
    versions = [];
    versionIndex = 0;
    previewSelection = null;
    instruction = '';
    lastToolbarStatus = '';
    previewStatus = '';
    lastPreviewStatus = '';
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
    clearTimeout(copyTimer);
    copyTimer = 0;
    toolbar?.remove();
    more?.remove();
    preview?.remove();
    notice?.remove();
    toolbar = null;
    more = null;
    toolbarWorkshop = null;
    preview = null;
    notice = null;
    povName = '';
    lastToolbarStatus = '';
    previewStatus = '';
    lastPreviewStatus = '';
    toolbarChips = new Map();
    mounted = false;
}
