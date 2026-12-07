// Focused passage editor: chrome around the host's #curEditTextarea. The textarea itself
// stays the host's; Story Studio only adds a header and footer beside it and removes them
// again when the edit closes.

import * as api from './api.js';
import { countWords, isManuscriptBlock } from './core.js';
import { h } from './dom.js';
import { variationState } from './variations.js';

export const READING_WORDS_PER_MINUTE = 230;
export const EDITOR_MOUNTS = Object.freeze({ head: 'sbstory-editor-head', foot: 'sbstory-editor-foot' });

let current = null;

/** Live numbers for the footer. */
export function editorStats(text, locale) {
    const value = String(text ?? '');
    const words = countWords(value, locale);
    const minutes = words > 0 ? Math.max(1, Math.round(words / READING_WORDS_PER_MINUTE)) : 0;
    return { words, chars: value.length, minutes };
}

export function formatEditorStats({ words, chars, minutes }) {
    const wordLabel = words === 1 ? 'word' : 'words';
    const charLabel = chars === 1 ? 'char' : 'chars';
    return `${words} ${wordLabel} \u00b7 ${chars} ${charLabel} \u00b7 ~${minutes} min read`;
}

/** Index of the nearest story passage above (-1) or below (+1) mesId, or -1 when none. */
export function adjacentPassage(chat, mesId, direction) {
    const list = Array.isArray(chat) ? chat : [];
    const step = direction < 0 ? -1 : 1;
    for (let index = Number(mesId) + step; index >= 0 && index < list.length; index += step) {
        if (isManuscriptBlock(list[index])) return index;
    }
    return -1;
}

export function variationBadgeText(message) {
    const { index, count } = variationState(message);
    return count > 1 ? `Version ${index + 1} of ${count}` : '';
}

function locale() {
    try {
        return globalThis.document?.documentElement?.lang || undefined;
    } catch {
        return undefined;
    }
}

function renderHead(mesId) {
    const message = api.ctx().chat?.[mesId];
    const snapshotOn = api.getSettings().autoSnapshotEdits !== false;
    const badge = variationBadgeText(message);
    const key = `${mesId}|${badge}|${snapshotOn}`;
    const head = current.head;
    if (head.dataset.sbstoryKey === key) return;
    head.dataset.sbstoryKey = key;
    head.replaceChildren(
        h('span', 'sbstory-editor-title', `Passage ${mesId + 1}`),
        h('span', 'sbstory-editor-variation', badge, { hidden: !badge }),
        h('span', 'sbstory-editor-snapshot', 'Snapshot on save', {
            hidden: !snapshotOn,
            title: 'A large change keeps the old text as a version you can switch back to.',
        }),
    );
}

function renderStats() {
    if (!current) return;
    const text = formatEditorStats(editorStats(current.textarea.value, locale()));
    if (current.stats.textContent !== text) current.stats.textContent = text;
}

function scheduleStats() {
    if (!current || current.frame) return;
    const raf = globalThis.requestAnimationFrame ?? ((callback) => setTimeout(callback, 16));
    current.frame = raf(() => {
        if (!current) return;
        current.frame = 0;
        renderStats();
    });
}

/** Save the open edit, then open the next passage up or down in the editor. */
export async function jumpPassage(direction) {
    if (!current || current.jumping) return false;
    const { mesId } = current;
    const target = adjacentPassage(api.ctx().chat, mesId, direction);
    if (target < 0) return false;
    current.jumping = true;
    const closed = await api.finishOpenEdit();
    if (current) current.jumping = false;
    if (!closed) return false;
    const mes = document.querySelector(`#chat .mes[mesid="${target}"]`);
    const edit = mes?.querySelector('.mes_edit');
    if (!edit) return false;
    mes.scrollIntoView?.({ block: 'nearest' });
    edit.click();
    return true;
}

function onKeydown(event) {
    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    event.stopPropagation();
    void jumpPassage(event.key === 'ArrowUp' ? -1 : 1);
}

/** Add the header and footer around the open editor. Safe to call repeatedly. */
export function attachPassageEditor(textarea, mesId) {
    if (!textarea || !Number.isInteger(mesId)) return null;
    if (current?.textarea === textarea) {
        renderHead(mesId);
        return current;
    }
    detachPassageEditor();
    const controller = new AbortController();
    const head = h('div', EDITOR_MOUNTS.head, '', { role: 'group', 'aria-label': 'Passage editor' });
    const stats = h('span', 'sbstory-editor-stats', '', { 'aria-live': 'polite' });
    const foot = h('div', EDITOR_MOUNTS.foot);
    foot.append(stats, h('span', 'sbstory-editor-keys', 'Alt+Up or Alt+Down moves to the next passage'));
    textarea.before(head);
    textarea.after(foot);
    textarea.classList.add('sbstory-editor-textarea');
    current = { textarea, mesId, head, foot, stats, controller, frame: 0, jumping: false };
    textarea.addEventListener('input', scheduleStats, { signal: controller.signal });
    textarea.addEventListener('keydown', onKeydown, { signal: controller.signal });
    renderHead(mesId);
    renderStats();
    return current;
}

export function refreshPassageEditor() {
    if (!current) return;
    if (!current.textarea.isConnected) {
        detachPassageEditor();
        return;
    }
    renderHead(current.mesId);
    renderStats();
}

export function detachPassageEditor() {
    if (!current) return;
    current.controller.abort();
    current.head.remove();
    current.foot.remove();
    current.textarea.classList.remove('sbstory-editor-textarea');
    current = null;
}

export function activePassageEditor() {
    return current ? { mesId: current.mesId, textarea: current.textarea } : null;
}
