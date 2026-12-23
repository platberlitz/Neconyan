/**
 * DOM layer: the story bar, block stamping, the
 * tap-to-edit bridge into the host's own message editor, the wand entry and
 * the settings drawer. The manuscript look itself is style.css under body.sbstory.
 * The mode button, the wand entry and the drawer shell come from shell.js, which
 * index.js keeps on the page before these writing tools have loaded.
 */
import * as api from './api.js';
import { button, storyOwnsKey } from './dom.js';
import { openConnection, openRoleRouting } from './presets.js';
import { describeSaved, describeUse, roleLabel } from './consent.js';
import { getCurrentLocale, t, translate } from '../../../../i18n.js';
import { formatLocalizedCount } from '../../../../localization-format.js';
import { BODY_CLASS, DEFAULT_RULES, classifyBlock, computeJoins, formatDuration, isCompactedProse, manuscriptWordCount } from './core.js';
import { STUDIO_MOUNTS, applyStudio, configureStudio, openInspectorTab, unmountStudio } from './studio.js';
import { cleanupManuscript, renderAll as renderManuscript } from './manuscript.js';
import { attachPassageEditor, detachPassageEditor } from './passage-editor.js';
import { addWasRefused, forgetText, useStatusNode } from './unsaved.js';
import { syncWritingBox } from './writing-box.js';
import { mountVariations, recordManualEditSnapshot, unmountVariations } from './variations.js';
import { el, ensureEntryChrome, getEntryDrawer, refreshEntryChrome, releaseEntryChrome } from './shell.js';

export { el };

const BAR_ID = 'sbstory-bar';
export const PREWRITE_TRAY_ID = 'sbstory-prewrite-tray';
const HINT_KEY = 'NeconyanStoryMode_editHintShown';

let bar = null;
let directionWrap = null;
let directionInput = null;
let wordCount = null;
let saveStatus = null;
let stopExportFallback = null;
let barStatus = null;
let barStatusSaveWait = false;
let thinkingPopup = null;
let drawer = null;
let drawerContent = null;
let drawerHandlers = { onChatToggle: null, onChange: null };
let lastEditor = null;
let prewriteTray = null;
let cancelEditorReveal = null;
let listenerController = null;
let drawerRerenderPending = false;
let drawerCharacter = undefined;
let editHintShown = false;
const cardDrafts = new Map();

function sameChat(context) {
    const current = api.ctx();
    return current.chat === context.chat && current.chatId === context.chatId
        && current.characterId === context.characterId && current.groupId === context.groupId;
}

/** Keep host shortcuts outside our popups, without cancelling native keys or Popup's own Enter handler. */
function containPopupKeys(event) {
    event.stopPropagation();
}

/** A bar button. Enter stays on the button, so the host's composer never sends with it. */
function iconButton({ id, icon, label, title, variant = 'secondary', base = 'menu_button_icon sbstory-btn', onClick }) {
    return button(label, {
        icon,
        variant,
        base,
        labelClass: 'sbstory-btn-label',
        attrs: {
            id,
            title: title || label,
            'aria-label': label,
            onkeydown: (event) => {
                if (event.key === 'Enter') event.stopPropagation();
            },
        },
        onClick: (event) => {
            event.preventDefault();
            void onClick(event);
        },
    });
}

// ---------------------------------------------------------------- story bar

export function mountBar() {
    if (bar) {
        placeBar();
        return bar;
    }
    bar = el('div', { className: 'flex-container flexGap5 sbstory-bar', attrs: { id: BAR_ID, hidden: true, role: 'group', 'aria-label': 'Meownuscript', 'aria-busy': 'false' } });
    directionWrap = el('div', { className: 'sbstory-direction-wrap', attrs: { id: 'sbstory-direction-wrap', hidden: true } });
    directionInput = el('input', {
        className: 'text_pole sbstory-direction',
        attrs: {
            id: 'sbstory-direction',
            type: 'text',
            placeholder: 'Where should the next passage go?',
            'aria-label': 'Direction for the next passage',
            autocomplete: 'off',
        },
    });
    directionInput.addEventListener('keydown', (event) => {
        if (event.isComposing) {
            return;
        }
        if (event.key === 'Enter') {
            event.preventDefault();
            event.stopImmediatePropagation();
            void onContinue();
        } else if (event.key === 'Escape') {
            event.preventDefault();
            event.stopImmediatePropagation();
            toggleDirection();
            document.getElementById('send_textarea')?.focus();
        }
    });
    directionInput.addEventListener('input', refreshDirectionToggle);
    directionWrap.append(directionInput);
    // fa-signs-post, not fa-compass: the host's own action row one line below already uses a compass.
    const directionToggle = iconButton({ id: 'sbstory-direction-toggle', icon: 'fa-signs-post', label: 'Direction', title: 'Tell the model where the next passage should go. Used once.', onClick: toggleDirection });
    directionToggle.setAttribute('aria-controls', 'sbstory-direction-wrap');
    directionToggle.setAttribute('aria-expanded', 'false');
    wordCount = el('small', { className: 'sbstory-words', attrs: { id: 'sbstory-words', title: 'Words in the manuscript (hidden blocks left out)' } });
    saveStatus = el('small', { className: 'sbstory-save', attrs: { id: 'sbstory-save', role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' } });
    useStatusNode(saveStatus);
    barStatus = el('span', { className: 'sbstory-status', attrs: { role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' } });
    // Reading order: the direction line, the small tools, then Continue at the end of the row.
    bar.append(
        directionWrap,
        iconButton({ id: 'sbstory-retry', icon: 'fa-arrows-rotate', label: 'Retry', title: 'Redo the last continuation (Alt+R)', onClick: () => runHistoryAction('retry', 'Retry') }),
        iconButton({ id: 'sbstory-undo', icon: 'fa-rotate-left', label: 'Undo', title: 'Remove the last continuation (Alt+Z)', onClick: () => runHistoryAction('undo', 'Undo') }),
        iconButton({ id: 'sbstory-redo', icon: 'fa-rotate-right', label: 'Redo', title: 'Put the last removed continuation back (Alt+Y)', onClick: () => runHistoryAction('redo', 'Redo') }),
        directionToggle,
        iconButton({ id: 'sbstory-add', icon: 'fa-plus', label: 'Add', title: 'Add this to the story. No model involved.', onClick: onAdd }),
        iconButton({ id: 'sbstory-continue', icon: 'fa-feather-pointed', label: 'Continue', variant: 'primary', title: 'Continue the story from where the text stops. Text in the box is added first. (Alt+Enter)', onClick: onContinue }),
        barStatus,
        el('span', { className: 'sbstory-status', attrs: { id: 'sbstory-retry-reason' } }),
    );
    bar.querySelector('#sbstory-retry').setAttribute('aria-describedby', 'sbstory-retry-reason');
    // The More menu's Export falls back to a plain-text download until the export dialog claims it.
    stopExportFallback ??= configureStudio({
        onExport: exportManuscript,
        onConnection: () => openConnection(document.getElementById('sbstory-more-button')),
    });
    placeBar();
    watchDock();
    return bar;
}

/** Plain-text download of the manuscript; the host has no export without `Name:` prefixes. */
function exportManuscript() {
    const { text, fileName } = api.manuscript();
    if (!text) {
        api.toast('info', 'Nothing to export yet.');
        return;
    }
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    const link = el('a', { attrs: { href: url, download: fileName } });
    link.click();
    URL.revokeObjectURL(url);
}

function placeBar() {
    const sendForm = document.getElementById('send_form');
    const anchor = document.getElementById('nonQRFormItems');
    if (!sendForm || !bar) {
        return;
    }
    if (anchor && anchor.parentElement === sendForm) {
        if (bar.previousElementSibling !== anchor) {
            anchor.after(bar);
        }
    } else if (bar.parentElement !== sendForm) {
        sendForm.append(bar);
    }
    placePrewriteTray();
}

/** Track C renders its pre-write suggestions into this tray, which always sits directly above the text box. */
function placePrewriteTray() {
    if (!bar?.parentElement) {
        return;
    }
    if (!prewriteTray) {
        prewriteTray = document.getElementById(PREWRITE_TRAY_ID) ?? el('div', {
            className: 'sbstory-prewrite-tray',
            attrs: { id: PREWRITE_TRAY_ID, role: 'region', 'aria-label': 'Before you write' },
        });
        prewriteTray.hidden = bar.hidden;
    }
    const box = document.getElementById('nonQRFormItems');
    const below = box?.parentElement === bar.parentElement ? box : bar;
    if (prewriteTray.nextElementSibling !== below) {
        below.before(prewriteTray);
    }
}

export function getPrewriteTray() {
    return prewriteTray;
}

function setBarStatus(text, { saveWait = false } = {}) {
    barStatusSaveWait = Boolean(saveWait);
    if (barStatus) barStatus.textContent = text;
}

/** The direction typed for the next passage, as the bar holds it. */
export function getDirectionText() {
    return directionInput?.value?.trim() ?? '';
}

const hasModel = () => !document.getElementById('send_form')?.classList.contains('no-connection');

/** Puts the words in the box into the story as they are. The box keeps them until the save is confirmed. */
export async function onAdd() {
    const textarea = document.getElementById('send_textarea');
    if (!textarea || api.isBusy()) {
        return;
    }
    const text = String(textarea.value);
    if (!text.trim()) {
        textarea.focus();
        return;
    }
    setBarStatus('');
    const context = { ...api.ctx() };
    const byKeyboard = document.getElementById('sbstory-add')?.matches(':focus-visible');
    const { added, error } = await api.addOwnPassage(text);
    if (!sameChat(context)) {
        return;
    }
    if (!added) {
        addWasRefused(error);
        if (byKeyboard) textarea.focus({ preventScroll: true });
        return;
    }
    if (textarea.value === text) {
        textarea.value = '';
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
        forgetText();
    }
    textarea.focus({ preventScroll: true });
    setBarStatus('Added.');
}

/** Enter and Send: the model writes on when there is one, otherwise the words are simply added. */
export function onSubmit() {
    return hasModel() ? onContinue() : onAdd();
}

/** Which of Add and Continue is offered follows the connection and the text box. */
export function refreshDock() {
    const add = document.getElementById('sbstory-add');
    const go = document.getElementById('sbstory-continue');
    if (!bar || bar.hidden || !add || !go) {
        return;
    }
    const connected = hasModel();
    const busy = bar.hasAttribute('data-busy');
    const hasText = Boolean(document.getElementById('send_textarea')?.value.trim());
    add.hidden = connected && !hasText;
    add.disabled = busy || !hasText;
    add.toggleAttribute('data-main', !connected);
    go.hidden = !connected;
    const direction = document.getElementById('sbstory-direction-toggle');
    if (direction) {
        direction.disabled = busy || !connected;
    }
    refreshDirectionToggle();
    refreshEmptyPage();
}

/** An empty story says where the first line goes; pressing it lands in the text box. */
function refreshEmptyPage() {
    const chat = document.getElementById('chat');
    const shown = document.getElementById('sbstory-empty-page');
    const empty = Boolean(api.isBlankStory() && !bar?.hidden && !api.ctx().chat?.length);
    if (!empty) {
        removeEmptyPage();
    } else if (chat && !shown) {
        const line = el('button', { className: 'sbstory-empty-page', attrs: { id: 'sbstory-empty-page', type: 'button' }, text: t`Your first line goes here.` });
        line.addEventListener('click', () => document.getElementById('send_textarea')?.focus());
        const ideas = button('Brainstorm first', { variant: 'quiet', className: 'sbstory-empty-ideas', title: 'Plan the story in Ideas before you write', onClick: () => openInspectorTab('ideas') });
        ideas.id = 'sbstory-empty-ideas';
        chat.append(line, ideas);
    }
}

function removeEmptyPage() {
    document.getElementById('sbstory-empty-page')?.remove();
    document.getElementById('sbstory-empty-ideas')?.remove();
}

let dockWatch = null;

function watchDock() {
    dockWatch?.abort();
    dockWatch = new AbortController();
    const { signal } = dockWatch;
    document.addEventListener('input', (event) => {
        if (event.target?.id === 'send_textarea') refreshDock();
    }, { signal });
    const form = document.getElementById('send_form');
    if (form) {
        const observer = new MutationObserver(() => refreshBar());
        observer.observe(form, { attributes: true, attributeFilter: ['class'] });
        signal.addEventListener('abort', () => observer.disconnect());
    }
}

function unwatchDock() {
    dockWatch?.abort();
    dockWatch = null;
    removeEmptyPage();
}

async function onContinue() {
    if (api.isBusy()) {
        return;
    }
    setBarStatus('');
    const textarea = document.getElementById('send_textarea');
    const hasText = Boolean(textarea && String(textarea.value).length);
    const direction = directionInput?.value?.trim() ?? '';
    await api.continueStory({ hasText, direction });
}

async function runHistoryAction(kind, label) {
    if (api.isBusy()) return;
    if (kind === 'retry') {
        const availability = api.storyRetryAvailability();
        if (!availability.available) {
            refreshBar();
            setBarStatus(availability.reason, { saveWait: Boolean(api.RETRY_SAVE_REASON) && availability.reason === api.RETRY_SAVE_REASON });
            api.toast('info', availability.reason);
            openRoleRouting(availability.role);
            return;
        }
    }
    const context = { ...api.ctx() };
    setBarStatus('');
    try {
        const completed = await api[kind]();
        if (completed === true && sameChat(context) && barStatus && !bar.hidden && !barStatus.textContent) {
            setBarStatus(`${label} complete.`);
        }
    } catch (error) {
        console.error(`[Story Mode] ${kind} failed`, error);
        if (sameChat(context) && barStatus && !bar.hidden) {
            api.toast('error', `${label} failed. Try again.`);
        }
    }
}

/** Called from afterGeneration, not from streamed-token updates. */
export function reportGenerationResult(action) {
    if (action?.success && action.context && sameChat(action.context) && barStatus && !bar.hidden) {
        setBarStatus('Continuation added.');
    }
}

function toggleDirection() {
    if (!directionWrap) {
        return;
    }
    directionWrap.hidden = !directionWrap.hidden;
    document.getElementById('sbstory-direction-toggle')?.setAttribute('aria-expanded', String(!directionWrap.hidden));
    refreshDirectionToggle();
    if (!directionWrap.hidden) {
        directionInput.focus();
    }
}

/** The toggle lights up while a direction is typed but the panel is closed, so an armed Continue is visible. */
function refreshDirectionToggle() {
    const toggle = document.getElementById('sbstory-direction-toggle');
    if (!toggle || !directionWrap || !directionInput) {
        return;
    }
    const armed = directionWrap.hidden && directionInput.value.trim().length > 0;
    toggle.toggleAttribute('data-set', armed);
    toggle.title = armed
        ? `Next Continue is steered: "${directionInput.value.trim()}"`
        : hasModel()
            ? 'Tell the model where the next passage should go. Used once.'
            : 'Connect a model to get suggestions.';
}

/** Puts a chosen direction (a Suggestion Card or a Brief) into the bar, ready for the next Continue. */
export function setDirectionText(text) {
    if (!directionWrap || !directionInput) {
        return false;
    }
    directionInput.value = String(text ?? '').trim();
    directionWrap.hidden = false;
    document.getElementById('sbstory-direction-toggle')?.setAttribute('aria-expanded', 'true');
    refreshDirectionToggle();
    directionInput.focus();
    return true;
}

export function clearDirectionInput(submitted) {
    if (submitted === undefined) setBarStatus('');
    if (directionInput && (submitted === undefined || directionInput.value.trim() === submitted)) {
        directionInput.value = '';
        refreshDirectionToggle();
    }
}

export function setBusy(busy) {
    refreshMenuItem();
    if (!bar) {
        return;
    }
    bar.toggleAttribute('data-busy', Boolean(busy));
    bar.setAttribute('aria-busy', String(Boolean(busy)));
    for (const id of ['sbstory-add', 'sbstory-continue', 'sbstory-retry', 'sbstory-undo', 'sbstory-redo', 'sbstory-direction-toggle', 'sbstory-direction']) {
        const button = document.getElementById(id);
        if (button) {
            button.disabled = Boolean(busy);
        }
    }
    if (!busy) {
        refreshBar();
    }
}

/** The count sits beside the Studio title; without the Studio header it stays at the end of the bar. */
function placeWordCount() {
    if (!wordCount) return;
    const slot = document.getElementById(STUDIO_MOUNTS.words);
    if (slot) {
        if (wordCount.parentNode !== slot) slot.append(wordCount, saveStatus);
    } else if (bar && wordCount.parentNode !== bar) {
        const wrap = bar.querySelector('#sbstory-direction-wrap');
        if (wrap) wrap.before(wordCount, saveStatus);
        else bar.append(wordCount, saveStatus);
    }
}

/** Undo/Retry/Redo only light up when the last block can actually be taken back or put back; the word count follows the chat. */
export function refreshBar() {
    placeWordCount();
    if (!bar || bar.hidden || bar.hasAttribute('data-busy')) {
        return;
    }
    const revertable = api.canUndo();
    const context = api.ctx();
    const words = manuscriptWordCount(context.chat, context.getCurrentLocale?.());
    if (wordCount) {
        const locale = getCurrentLocale();
        let countText = String(words);
        try {
            countText = words.toLocaleString(locale);
        } catch {
            // Keep the count readable if the browser rejects the selected locale.
        }
        const arabic = locale === 'ar-sa';
        const formatted = formatLocalizedCount(words, locale, {
            one: () => translate('${0} word', 'scoped.story_mode.word_count_one'),
            many: () => translate('${0} words', 'scoped.story_mode.word_count_many'),
            other: () => translate('Word count: ${0}', 'scoped.story_mode.word_count_other'),
            oneCategory: arabic,
            manyCategory: arabic ? 'few' : undefined,
            number: countText,
        });
        if (wordCount.dataset.formatted !== formatted) {
            wordCount.dataset.formatted = formatted;
            const splitAt = formatted.indexOf(countText);
            if (splitAt === -1) {
                wordCount.replaceChildren(el('span', { className: 'sbstory-words-num', attrs: { 'data-i18n-ignore': '' }, text: formatted }));
            } else {
                const before = formatted.slice(0, splitAt);
                const after = formatted.slice(splitAt + countText.length);
                const unitText = text => text.replace(/^ /, '\u00a0').replace(/ $/, '\u00a0');
                wordCount.replaceChildren(
                    ...(before ? [el('span', { className: 'sbstory-words-unit', attrs: { 'data-i18n-ignore': '' }, text: unitText(before) })] : []),
                    el('span', { className: 'sbstory-words-num', attrs: { 'data-i18n-ignore': '' }, text: countText }),
                    ...(after ? [el('span', { className: 'sbstory-words-unit', attrs: { 'data-i18n-ignore': '' }, text: unitText(after) })] : []),
                );
            }
        }
    }
    const retry = document.getElementById('sbstory-retry');
    if (retry) {
        const { available, reason } = hasModel()
            ? api.storyRetryAvailability()
            : { available: false, reason: 'Connect a model to get suggestions.' };
        const disabled = String(!available);
        const title = available ? 'Retry the last passage (Alt+R)' : reason;
        if (retry.getAttribute('aria-disabled') !== disabled) retry.setAttribute('aria-disabled', disabled);
        if (retry.title !== title) retry.title = title;
        const description = document.getElementById('sbstory-retry-reason');
        if (description.textContent !== reason) description.textContent = reason;
        if (barStatusSaveWait && reason !== api.RETRY_SAVE_REASON) {
            setBarStatus('');
        }
    }
    for (const [id, enabled] of [['sbstory-undo', revertable], ['sbstory-redo', api.canRedo()]]) {
        const button = document.getElementById(id);
        if (button) {
            button.disabled = !enabled;
        }
    }
    refreshDock();
}

// ---------------------------------------------------------------- host editor

/** Called from the #chat mutation observer: notices a host editor opening so an unchanged close keeps its cuts. */
export function checkEditor() {
    if (!document.body.classList.contains(BODY_CLASS)) {
        return;
    }
    for (const reasoning of document.querySelectorAll('#chat .reasoning_edit_textarea')) {
        if (reasoning.getAttribute('aria-label') !== 'Edit reasoning') reasoning.setAttribute('aria-label', 'Edit reasoning');
        const details = reasoning.closest('details');
        if (details && !details.open) {
            details.open = true;
        }
    }
    const textarea = document.getElementById('curEditTextarea');
    if (lastEditor?.textarea === textarea) {
        return;
    }
    cancelEditorReveal?.();
    detachPassageEditor();
    if (lastEditor && sameChat(lastEditor.context)) {
        const closed = lastEditor;
        const current = api.ctx().chat?.[closed.mesid];
        if (current && typeof current.mes === 'string' && current.mes !== closed.previous) {
            recordManualEditSnapshot(closed.mesid, closed.previous, current.mes)
                .catch(error => console.warn('[Story Studio] Could not keep the earlier version', error));
        }
    }
    if (lastEditor && !textarea && sameChat(lastEditor.context) && !api.isBusy()) {
        const focused = document.activeElement;
        if (!focused || focused === document.body || lastEditor.mes.contains(focused)) {
            lastEditor.mes.querySelector('.mes_edit')?.focus({ preventScroll: true });
        }
    }
    lastEditor = null;
    if (!textarea) {
        return;
    }
    const mes = textarea.closest('.mes');
    const mesid = Number(mes?.getAttribute('mesid'));
    if (!Number.isInteger(mesid)) {
        return;
    }
    textarea.setAttribute('aria-label', `Edit passage ${mesid + 1}`);
    const context = api.ctx();
    lastEditor = { textarea, mes, mesid, previous: String(context.chat?.[mesid]?.mes ?? ''), context: { ...context } };
    api.noteEditOpened(mesid);
    attachPassageEditor(textarea, mesid);
    revealEditor(textarea);
}

// ---------------------------------------------------------------- block stamping (origin, joins, model-tail shading)

export function stampBlocks() {
    const context = api.ctx();
    const chat = context.chat;
    if (!Array.isArray(chat)) {
        return;
    }
    const joins = computeJoins(chat);
    const shading = api.getSettings().shading;
    for (const mesEl of document.querySelectorAll('#chat .mes[mesid]')) {
        const index = Number(mesEl.getAttribute('mesid'));
        const message = chat[index];
        if (!message) {
            continue;
        }
        const { origin, cut } = classifyBlock(message);
        if (mesEl.dataset.sbstoryOrigin !== origin) mesEl.dataset.sbstoryOrigin = origin;
        if (joins.has(index)) {
            if (mesEl.dataset.sbstoryJoin !== '') mesEl.dataset.sbstoryJoin = '';
        } else {
            delete mesEl.dataset.sbstoryJoin;
        }
        if (isCompactedProse(message)) {
            if (mesEl.dataset.sbstoryCompacted !== 'true') mesEl.dataset.sbstoryCompacted = 'true';
        } else if (mesEl.hasAttribute('data-sbstory-compacted')) {
            delete mesEl.dataset.sbstoryCompacted;
        }
        if (origin === 'mixed' && shading) {
            wrapTail(mesEl, message, index, cut);
        } else {
            unwrapTail(mesEl);
        }
        updateThinkingButton(mesEl, message);
    }
}

export function cleanupStamps() {
    for (const mesEl of document.querySelectorAll('#chat .mes[data-sbstory-origin]')) {
        delete mesEl.dataset.sbstoryOrigin;
        delete mesEl.dataset.sbstoryJoin;
        unwrapTail(mesEl);
    }
    for (const mesEl of document.querySelectorAll('#chat .mes[data-sbstory-compacted]')) {
        delete mesEl.dataset.sbstoryCompacted;
    }
    for (const btn of document.querySelectorAll('.sbstory-thinking-btn')) {
        btn.remove();
    }
    const popup = thinkingPopup;
    thinkingPopup = null;
    void popup?.completeCancelled();
}

function unwrapTail(mesEl) {
    const text = mesEl.querySelector('.mes_text');
    if (!text || !text.querySelector('.sbstory-model')) {
        return;
    }
    for (const span of text.querySelectorAll('.sbstory-model')) {
        span.replaceWith(...span.childNodes);
    }
    text.normalize();
    delete text.dataset.sbstoryWrapped;
}

/**
 * Shades the model's part of a block the user started. The user's prefix is
 * rendered the same way the host renders the block, and its visible length is
 * used to find the split point in the rendered text.
 * ponytail: markup that spans the cut moves the shading by a few characters.
 */
function wrapTail(mesEl, message, index, cut) {
    const text = mesEl.querySelector('.mes_text');
    if (!text || text.querySelector('#curEditTextarea')) {
        return;
    }
    const key = `${cut}:${String(message.mes ?? '').length}`;
    if (text.dataset.sbstoryWrapped === key && text.querySelector('.sbstory-model')) {
        return;
    }
    unwrapTail(mesEl);
    let prefixLength = 0;
    try {
        const html = api.ctx().messageFormatting(String(message.mes ?? '').slice(0, cut), message.name, message.is_system, message.is_user, index, {}, false);
        const probe = document.createElement('div');
        probe.innerHTML = html;
        prefixLength = probe.textContent.replace(/\s+$/u, '').length;
    } catch (error) {
        console.warn('[Story Mode] could not measure the user prefix', error);
        return;
    }
    const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
    const tail = [];
    let seen = 0;
    let node;
    while ((node = walker.nextNode())) {
        const length = node.nodeValue.length;
        if (seen + length <= prefixLength) {
            seen += length;
            continue;
        }
        if (seen < prefixLength) {
            node.splitText(prefixLength - seen);
            seen = prefixLength;
            continue;
        }
        tail.push(node);
    }
    for (const textNode of tail) {
        if (!textNode.nodeValue) {
            continue;
        }
        const span = document.createElement('span');
        span.className = 'sbstory-model';
        textNode.replaceWith(span);
        span.append(textNode);
    }
    text.dataset.sbstoryWrapped = key;
}

// ---------------------------------------------------------------- consolidated reasoning dialog & button

export function updateThinkingButton(mesEl, message) {
    const buttons = mesEl.querySelector('.mes_buttons');
    if (!buttons) {
        return;
    }
    let btn = buttons.querySelector('.sbstory-thinking-btn');
    const reasonings = api.getMessageReasonings(message);
    if (!reasonings || reasonings.length === 0) {
        btn?.remove();
        return;
    }
    if (!btn) {
        btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'mes_button sbstory-thinking-btn fa-solid fa-brain';
        btn.addEventListener('click', (event) => {
            event.stopPropagation();
            event.preventDefault();
            const index = Number(mesEl.getAttribute('mesid'));
            const msg = api.ctx().chat?.[index] ?? message;
            void openThinkingDialog(msg, btn);
        });
        btn.addEventListener('keydown', (event) => {
            if (event.key === 'Enter') {
                event.stopPropagation();
            }
        });
        buttons.appendChild(btn);
    }
    const count = reasonings.length;
    const duration = reasonings.reduce((sum, r) => sum + (Number(r.duration) || 0), 0);
    const timeStr = duration > 0 ? ` (${formatDuration(duration)})` : '';
    btn.title = count > 1
        ? `View ${count} reasoning thoughts${timeStr}`
        : `View reasoning trace${timeStr}`;
    btn.setAttribute('aria-label', btn.title);
}

async function copyReasoning(text) {
    const focused = document.activeElement;
    try {
        const context = api.ctx();
        const { copyText } = typeof context.copyText === 'function' ? context : await import('/scripts/utils.js');
        const clipboard = typeof globalThis.navigator?.clipboard?.writeText === 'function';
        const execCommand = document.execCommand;
        let copied = false;
        let result;
        try {
            if (!clipboard) {
                // The host's synchronous fallback drops this result. Restore the method before awaiting anything.
                document.execCommand = function (...args) {
                    try {
                        const success = execCommand?.apply(this, args) === true;
                        if (args[0] === 'copy') copied = success;
                        return success;
                    } catch {
                        return false;
                    }
                };
            }
            result = copyText(text);
        } finally {
            if (!clipboard) document.execCommand = execCommand;
        }
        const outcome = await result;
        if (outcome === false || (!clipboard && !copied && outcome !== true)) {
            throw new Error('Your browser did not confirm the copy. Try again.');
        }
        api.toast('success', 'Reasoning copied.');
    } catch (error) {
        console.warn('[Story Mode] copy failed', error);
        api.toast('error', 'Could not copy. Select the text and copy it manually.');
    } finally {
        if (focused?.isConnected && document.activeElement === document.body) {
            focused.focus({ preventScroll: true });
        }
    }
}

export async function openThinkingDialog(message, opener = document.activeElement) {
    const reasonings = api.getMessageReasonings(message);
    if (!reasonings.length || thinkingPopup) {
        return;
    }
    const context = { ...api.ctx() };
    const content = el('div', { className: 'sbstory-dialog-content' });
    const header = el('div', { className: 'sbstory-dialog-header' });
    const titleWrap = el('div', { className: 'sbstory-dialog-title-wrap' });
    titleWrap.append(
        el('i', { className: 'fa-solid fa-brain', attrs: { 'aria-hidden': 'true' } }),
        el('h3', { text: 'Reasoning Trace', attrs: { id: 'sbstory-thinking-title' } }),
    );
    const actions = el('div', { className: 'sbstory-dialog-header-actions' });
    const copyBtn = el('button', { className: 'menu_button sbstory-dialog-btn fa-solid fa-copy', attrs: { type: 'button', title: 'Copy all reasoning', 'aria-label': 'Copy all reasoning' } });
    copyBtn.addEventListener('click', async () => {
        const fullText = reasonings.map((r, i) => {
            const label = reasonings.length > 1
                ? `[${i === 0 ? 'Passage 1' : 'Continuation ' + i}${r.duration ? ' - ' + formatDuration(r.duration) : ''}]\n`
                : '';
            return `${label}${r.text}`;
        }).join('\n\n');
        await copyReasoning(fullText);
    });

    const closeBtn = el('button', { className: 'menu_button sbstory-dialog-btn fa-solid fa-xmark', attrs: { type: 'button', title: 'Close', 'aria-label': 'Close reasoning', autofocus: true } });
    actions.append(copyBtn, closeBtn);
    header.append(titleWrap, actions);

    const body = el('div', { className: 'sbstory-dialog-body', attrs: { tabindex: '0', role: 'region', 'aria-label': 'Reasoning history' } });

    reasonings.forEach((entry, i) => {
        const entryEl = document.createElement('details');
        entryEl.className = 'sbstory-thought-entry';
        entryEl.open = true;

        const summary = document.createElement('summary');
        summary.className = 'sbstory-thought-summary';

        const label = document.createElement('span');
        label.className = 'sbstory-thought-label';
        label.textContent = reasonings.length > 1
            ? (i === 0 ? 'Passage 1' : `Continuation ${i}`)
            : 'Thoughts';
        summary.appendChild(label);

        if (entry.duration) {
            const dur = document.createElement('span');
            dur.className = 'sbstory-thought-duration';
            dur.textContent = formatDuration(entry.duration);
            summary.appendChild(dur);
        }

        const stepCopy = document.createElement('button');
        stepCopy.type = 'button';
        stepCopy.className = 'sbstory-thought-copy fa-solid fa-copy';
        stepCopy.dataset.i18nIgnore = '';
        stepCopy.title = t`Copy this thought`;
        const copyLabel = reasonings.length === 1 ? t`Copy thoughts`
            : i === 0 ? t`Copy thoughts for passage 1` : t`Copy thoughts for continuation ${i}`;
        stepCopy.setAttribute('aria-label', copyLabel);
        stepCopy.addEventListener('click', async (e) => {
            e.preventDefault();
            e.stopPropagation();
            await copyReasoning(entry.text);
        });
        summary.appendChild(stepCopy);

        const textDiv = document.createElement('div');
        textDiv.className = 'sbstory-thought-text';
        textDiv.dataset.i18nIgnore = '';
        textDiv.textContent = entry.text;

        entryEl.append(summary, textDiv);
        body.appendChild(entryEl);
    });

    content.append(header, body);
    const popup = new context.Popup(content, context.POPUP_TYPE.DISPLAY, '', { leftAlign: true });
    thinkingPopup = popup;
    popup.dlg.id = 'sbstory-thinking-dialog';
    popup.dlg.classList.add('sbstory-dialog');
    popup.dlg.setAttribute('aria-labelledby', 'sbstory-thinking-title');
    popup.dlg.addEventListener('keydown', containPopupKeys);
    popup.closeButton.style.display = 'none';
    closeBtn.addEventListener('click', () => void popup.completeCancelled());
    popup.dlg.addEventListener('click', (event) => {
        if (event.target !== popup.dlg) return;
        const rect = popup.dlg.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) {
            void popup.completeCancelled();
        }
    });
    try {
        await popup.show();
    } finally {
        if (thinkingPopup === popup) {
            thinkingPopup = null;
            if (sameChat(context) && opener?.isConnected && document.body.classList.contains(BODY_CLASS)) {
                opener.focus({ preventScroll: true });
            }
        }
    }
}

// ---------------------------------------------------------------- tap to edit, Escape saves

function showEditHintOnce() {
    if (editHintShown) {
        return;
    }
    editHintShown = true;
    const storage = api.ctx().accountStorage;
    try {
        if (storage?.getItem?.(HINT_KEY)) {
            return;
        }
        storage?.setItem?.(HINT_KEY, '1');
    } catch {
        // The hint still works when account storage is unavailable.
    }
    api.toast('info', 'Tap a paragraph to edit, or Tab to its Edit button. Select text to rewrite it. Done or Escape saves.');
}

export function bindClickToEdit() {
    const chat = document.getElementById('chat');
    if (!chat || chat.dataset.sbstoryBound) {
        return;
    }
    listenerController ??= new AbortController();
    chat.dataset.sbstoryBound = '1';
    chat.addEventListener('click', (event) => {
        if (!document.body.classList.contains(BODY_CLASS)) {
            return;
        }
        const target = event.target;
        if (!(target instanceof Element)) {
            return;
        }
        if (target.closest('#curEditTextarea, a, img, video, audio, summary, details, button, input, textarea, select, label, [role="button"], [tabindex], [contenteditable], .interactable, .mes_buttons, .mes_edit_buttons, .swipe_left, .swipeRightBlock, .code-copy, .mes_reasoning_details')) {
            return;
        }
        if (api.isBusy()) {
            return;
        }
        const editing = document.getElementById('curEditTextarea');
        const mes = target.closest('.mes');
        if (!mes) {
            if (editing) {
                editing.closest('.mes')?.querySelector('.mes_edit_done')?.click();
            }
            return;
        }
        if (!target.closest('.mes_text')) {
            return;
        }
        if (editing && editing.closest('.mes') === mes) {
            return;
        }
        if (String(globalThis.getSelection?.() ?? '').length > 0) {
            return;
        }
        const button = mes.querySelector('.mes_edit');
        if (!button) {
            return;
        }
        button.click();
    }, { signal: listenerController.signal });
}

/**
 * The host keeps the chat's scroll position when an editor opens, so a tap near
 * the bottom leaves the box off-screen. It also re-anchors the chat for eight
 * frames after every resize of the block (and, on narrow viewports, restores the
 * old position 200ms after opening), undoing any earlier scroll; reveal the box
 * once the block has stopped resizing and that window has passed.
 */
function revealEditor(textarea) {
    cancelEditorReveal?.();
    const mes = textarea.closest('.mes');
    if (!mes) {
        return;
    }
    const notBefore = performance.now() + 260;
    const context = { ...api.ctx() };
    let frame = 0;
    let frames = 0;
    let done = false;
    let timeout;
    const observer = new ResizeObserver(() => arm());
    const cancel = () => {
        done = true;
        observer.disconnect();
        cancelAnimationFrame(frame);
        clearTimeout(timeout);
        if (cancelEditorReveal === cancel) cancelEditorReveal = null;
    };
    const reveal = () => {
        if (done) return;
        cancel();
        if (sameChat(context) && textarea.isConnected && textarea === document.getElementById('curEditTextarea') && document.body.classList.contains(BODY_CLASS)) {
            textarea.scrollIntoView({ block: 'nearest' });
        }
    };
    const tick = () => {
        frames++;
        if (frames >= 10 && performance.now() >= notBefore) {
            reveal();
            return;
        }
        frame = requestAnimationFrame(tick);
    };
    const arm = () => {
        cancelAnimationFrame(frame);
        frames = 0;
        frame = requestAnimationFrame(tick);
    };
    cancelEditorReveal = cancel;
    observer.observe(mes);
    arm();
    timeout = setTimeout(reveal, 1500);
}

/** Alt+letter runs the matching bar button (physical keys, so the layout does not matter). */
const HOTKEY_BUTTONS = { KeyR: 'sbstory-retry', KeyZ: 'sbstory-undo', KeyY: 'sbstory-redo' };

/** Match the host's swipe condition, including focused buttons, but leave text fields' arrow keys alone. */
function composerIdle() {
    const composer = document.getElementById('send_textarea');
    const focused = document.activeElement;
    if (composer && String(composer.value) !== '') {
        return false;
    }
    return focused === composer || !(focused instanceof Element)
        || !focused.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), video');
}

function rewriteContextHint() {
    return api.storyRewriteControls().reason || 'The selected connection’s context limit determines how much saved history fits.';
}

/** Keyboard layer: Alt+Enter continue, Alt+R/Z/Y, host swipe keys held off, Escape keeps an edit. */
export function bindEscapeSave() {
    if (document.documentElement.dataset.sbstoryEscape) {
        return;
    }
    listenerController ??= new AbortController();
    document.documentElement.dataset.sbstoryEscape = '1';
    window.addEventListener('sbstory:role-routing-changed', () => {
        refreshBar();
        const hint = document.getElementById('sbstory-rewrite-context-hint');
        if (hint) hint.textContent = rewriteContextHint();
    }, { signal: listenerController.signal });
    if (api.RETRY_AVAILABILITY_EVENT) {
        window.addEventListener(api.RETRY_AVAILABILITY_EVENT, refreshBar, { signal: listenerController.signal });
    }
    document.addEventListener('keydown', (event) => {
        if (event.isComposing) return;
        const editButton = event.key === ' ' && event.target instanceof Element ? event.target.closest('.mes_edit') : null;
        // Windows reports AltGr as Ctrl+Alt when typing international characters.
        const altCommand = event.altKey && !event.metaKey && (event.key === 'Enter' || (!event.ctrlKey && HOTKEY_BUTTONS[event.code]));
        const swipeKey = (event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
        if ((!editButton && !altCommand && !swipeKey && event.key !== 'Escape') || !storyOwnsKey(event)) {
            return;
        }
        // A Studio surface is open over the page (the selection tools, a preview card, the connection popover).
        // It owns Escape through its own capture listener, which runs first and stops this handler.
        // When it let the key through, the key was not meant for it and the passage must not be saved behind it.
        // A surface that is fading out has already stopped listening, so the edit keeps its Escape.
        if (document.querySelector('.sbstory-float:not([hidden]):not([data-ui-closing="true"])')) {
            return;
        }
        if (editButton && !editButton.classList.contains('disabled') && !event.altKey && !event.ctrlKey && !event.metaKey) {
            event.preventDefault();
            event.stopImmediatePropagation();
            editButton.click();
            return;
        }
        if (altCommand) {
            if (event.key === 'Enter') {
                event.preventDefault();
                event.stopImmediatePropagation();
                if (!api.isBusy()) {
                    void onSubmit();
                }
                return;
            }
            event.preventDefault();
            event.stopImmediatePropagation();
            document.getElementById(HOTKEY_BUTTONS[event.code])?.click();
            return;
        }
        // The host swipes the whole last block on a bare ArrowLeft/ArrowRight; in a manuscript that is a stray keypress away from losing a passage.
        // The studio's tab list moves between tabs with the same keys and keeps them from the host itself.
        const onStudioTab = event.target instanceof Element && Boolean(event.target.closest('.sbstory-tab[role="tab"]'));
        if (swipeKey && !onStudioTab && composerIdle()) {
            event.stopImmediatePropagation();
            return;
        }
        if (event.key !== 'Escape') {
            return;
        }
        const textarea = document.getElementById('curEditTextarea');
        const editingMessage = textarea?.closest('.mes');
        const focused = document.activeElement;
        if (!textarea || (focused !== textarea && !editingMessage?.contains(focused))) {
            return;
        }
        if (document.querySelector('.autoComplete-wrap[data-macros-autocomplete-style], .autoComplete-detailsWrap[data-macros-autocomplete-style]')) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        textarea.closest('.mes')?.querySelector('.mes_edit_done')?.click();
    }, { capture: true, signal: listenerController.signal });
}

// ---------------------------------------------------------------- wand entry

/** Hands the mode button and the wand entry, already on the page, this module's handlers. */
export function ensureMenuItem({ onOpen }) {
    ensureEntryChrome({ onOpen, refresh: refreshMenuItem });
}

export function refreshMenuItem() {
    refreshEntryChrome({ busy: api.isBusy() });
}

// ---------------------------------------------------------------- settings drawer

export function ensureDrawer(handlers) {
    drawerHandlers = { ...drawerHandlers, ...handlers };
    // The drawer shell is on the page from startup and stays where the host last put it,
    // which may be the included-tool page.
    drawer = getEntryDrawer();
    if (!drawer) {
        return;
    }
    const content = drawer.querySelector('.inline-drawer-content');
    if (content && content !== drawerContent) {
        drawerContent = content;
        content.addEventListener('focusout', () => {
            // Change/blur handlers start their save before this deferred rebuild checks for it.
            queueMicrotask(() => {
                if (drawerRerenderPending) renderDrawer();
            });
        });
    }
    renderDrawer();
}

function checkboxRow({ id, label, checked, onChange }) {
    const wrap = el('label', { className: 'checkbox_label sbstory-row', attrs: { for: id } });
    const input = el('input', { attrs: { type: 'checkbox', id } });
    input.checked = Boolean(checked);
    input.addEventListener('change', async () => {
        const next = input.checked;
        input.disabled = true;
        input.setAttribute('data-sbstory-saving', '');
        try {
            if (await onChange(next) === false) {
                input.checked = !next;
            }
        } catch (error) {
            console.error('[Story Mode] setting could not be saved', error);
            input.checked = !next;
            api.toast('error', 'That Meownuscript setting could not be saved.');
        } finally {
            input.disabled = false;
            input.removeAttribute('data-sbstory-saving');
            if (input.isConnected) renderDrawer();
        }
    });
    wrap.append(input, el('span', { text: label }));
    return wrap;
}

/** Words for the chat row: whether this chat is a story and the one button that changes it. */
function chatStoryCopy(hasChat, isStory) {
    if (api.isBlankStory()) {
        return { status: 'This is a blank story, so it always opens as a manuscript.', action: 'Close this story' };
    }
    if (!hasChat) {
        return { status: 'Open a chat to make it a story.', action: 'Turn this chat into a story' };
    }
    return isStory
        ? { status: 'This chat is a story, so it opens as a manuscript.', action: 'Stop treating this chat as a story' }
        : { status: 'This chat is not a story yet.', action: 'Turn this chat into a story' };
}

function syncChatStoryRow(row) {
    const hasChat = api.hasChat();
    const isStory = hasChat && api.isStoryChat();
    const copy = chatStoryCopy(hasChat, isStory);
    const button = row.querySelector('#sbstory-opt-chat');
    row.querySelector('.sbstory-chat-story-status').textContent = copy.status;
    if (button.hasAttribute('data-sbstory-saving')) {
        return;
    }
    button.querySelector('span').textContent = copy.action;
    button.dataset.sbstoryNext = String(!isStory);
    button.disabled = !hasChat;
}

/** Only this button changes whether the chat is a story; leaving through the mode switcher keeps it one. */
function chatStoryRow() {
    const row = el('div', { className: 'sbstory-chat-story' });
    const button = el('button', { className: 'menu_button sbstory-chat-story-button', attrs: { id: 'sbstory-opt-chat', type: 'button' } });
    button.append(el('span'));
    button.addEventListener('click', async () => {
        const next = button.dataset.sbstoryNext === 'true';
        button.disabled = true;
        button.setAttribute('data-sbstory-saving', '');
        try {
            await drawerHandlers.onChatToggle?.(next, { renderDrawer: true });
        } catch (error) {
            console.error('[Story Mode] setting could not be saved', error);
            api.toast('error', 'That Meownuscript setting could not be saved.');
        } finally {
            button.removeAttribute('data-sbstory-saving');
            if (button.isConnected) renderDrawer();
        }
    });
    row.append(el('p', { className: 'sbstory-chat-story-status', attrs: { role: 'status' } }), button);
    syncChatStoryRow(row);
    return row;
}

function field(labelText, control, hint = '') {
    const wrap = el('div', { className: 'sbstory-field' });
    const label = el('label', { text: labelText, attrs: { for: control.id } });
    wrap.append(label, control);
    if (hint) {
        const id = `${control.id}-hint`;
        control.setAttribute('aria-describedby', [control.getAttribute('aria-describedby'), id].filter(Boolean).join(' '));
        wrap.append(el('small', { text: hint, attrs: { id } }));
    }
    return wrap;
}

/** The open story's own rules. A save meant for a story that has since closed is dropped. */
function storyRulesField() {
    const chatKey = api.chatKey();
    const box = el('textarea', { className: 'text_pole sbstory-textarea', attrs: { id: 'sbstory-opt-story-rules', rows: '3', maxlength: String(api.MAX_STORY_RULES), placeholder: 'Nothing extra for this story.' } });
    box.value = api.getStoryRules();
    box.addEventListener('change', async () => {
        if (api.chatKey() !== chatKey) return;
        try {
            await api.setStoryRules(box.value);
        } catch (error) {
            console.warn('[Story Mode] The story rules were not saved', error);
            api.toast('error', 'These rules were not saved. Try again.');
        }
    });
    return field('Rules for this story only', box, 'Sent with every passage of this story, after the rules above. Your other stories never see them.');
}

function agentLabel(agent) {
    // Every branch is the agent's name or a caption built with t; the row's label is marked as data where it is made.
    return !agent.enabled ? t`${agent.name} (switched off in Agents)`
        : agent.paused ? t`${agent.name} (paused by Meownuscript)` : agent.name;
}

export function renderDrawer() {
    if (!drawer) {
        return;
    }
    const content = drawer.querySelector('.inline-drawer-content');
    if (!content) {
        return;
    }
    const settings = api.getSettings();
    const character = api.currentCharacter();
    const card = api.getCardConfig();
    const cardRulesActive = Boolean(character && (card?.instruction ?? '').trim());
    const rulesLabel = cardRulesActive ? 'General rules (not used while this card has its own)' : 'Rules sent before the block being continued';
    // Keep the actual focused node and caret. Labels can refresh without rebuilding the form.
    const focused = document.activeElement;
    const editing = focused instanceof HTMLElement && content.contains(focused) && focused.matches('textarea, input:not([type="checkbox"]), select');
    if (character === drawerCharacter && (editing || content.querySelector('[data-sbstory-saving]'))) {
        drawerRerenderPending = true;
        const chatRow = content.querySelector('.sbstory-chat-story');
        if (chatRow) syncChatStoryRow(chatRow);
        const label = content.querySelector('label[for="sbstory-opt-rules"]');
        if (label) label.textContent = rulesLabel;
        content.querySelector('#sbstory-opt-rules')?.classList.toggle('sbstory-muted', cardRulesActive);
        for (const agent of api.listAgents() ?? []) {
            const input = document.getElementById(`sbstory-opt-agent-${agent.id}`);
            const text = input?.closest('label')?.querySelector('span');
            if (text) text.textContent = agentLabel(agent);
        }
        return;
    }
    drawerRerenderPending = false;
    drawerCharacter = character;
    content.replaceChildren();

    content.append(chatStoryRow());

    content.append(checkboxRow({
        id: 'sbstory-opt-default',
        label: 'Open new chats in Meownuscript unless the card or chat says otherwise',
        checked: settings.defaultOn,
        onChange: (value) => {
            api.updateSettings({ defaultOn: value });
            drawerHandlers.onChange?.();
        },
    }));

    if (character) {
        const cardKey = character.avatar || character;
        const isCurrentCard = () => {
            const current = api.currentCharacter();
            return (current?.avatar || current) === cardKey;
        };
        const section = el('div');
        // Preserve names when the localiser revisits translated captions.
        const { t, translate } = api.ctx();
        section.append(el('h4', { text: t`This card: ${character.name ?? translate('character')}`, attrs: { 'data-i18n-ignore': '' } }));
        section.append(el('small', { text: 'Saved inside the card, so they travel with it.' }));
        const cardDefault = el('select', { className: 'text_pole', attrs: { id: 'sbstory-opt-card-default' } });
        for (const [value, text] of [['', 'Use global default'], ['true', 'On'], ['false', 'Off']]) {
            cardDefault.append(el('option', { text, attrs: { value } }));
        }
        let previousDefault = typeof card?.default === 'boolean' ? String(card.default) : '';
        cardDefault.value = previousDefault;
        cardDefault.addEventListener('change', async () => {
            const value = cardDefault.value === '' ? undefined : cardDefault.value === 'true';
            cardDefault.disabled = true;
            cardDefault.setAttribute('data-sbstory-saving', '');
            try {
                if (await api.setCardConfig({ default: value }, character) === false) {
                    cardDefault.value = previousDefault;
                    api.toast('info', 'The card changed before this setting could be saved.');
                } else if (isCurrentCard()) {
                    previousDefault = value === undefined ? '' : String(value);
                    drawerHandlers.onChange?.();
                }
            } catch (error) {
                console.error('[Story Mode] card default could not be saved', error);
                cardDefault.value = previousDefault;
                api.toast('error', 'That card default could not be saved. Try again.');
            } finally {
                cardDefault.disabled = false;
                cardDefault.removeAttribute('data-sbstory-saving');
                if (cardDefault.isConnected) renderDrawer();
            }
        });
        section.append(field('Open chats with this card in Meownuscript', cardDefault, 'A saved choice for an individual chat still takes priority.'));

        const instruction = el('textarea', { className: 'text_pole sbstory-textarea', attrs: { id: 'sbstory-opt-card-rules', rows: '4', placeholder: 'Leave empty to use the rules below.' } });
        instruction.value = cardDrafts.get(cardKey)?.value ?? card?.instruction ?? '';
        const feedback = el('small', { attrs: { id: 'sbstory-card-rules-status', role: 'status', 'aria-atomic': 'true' } });
        instruction.setAttribute('aria-describedby', feedback.id);
        const saveRules = async () => {
            if (instruction.readOnly) return;
            const draft = { value: instruction.value, error: '' };
            cardDrafts.set(cardKey, draft);
            instruction.readOnly = true;
            instruction.setAttribute('data-sbstory-saving', '');
            saveRulesButton.disabled = true;
            feedback.textContent = 'Saving...';
            try {
                const saved = await api.setCardConfig({ instruction: draft.value.trim() }, character);
                if (saved === false) {
                    draft.error = 'Not saved: the card changed. Reopen this card to save your draft before reloading.';
                } else {
                    if (cardDrafts.get(cardKey) === draft) cardDrafts.delete(cardKey);
                    if (isCurrentCard()) drawerHandlers.onChange?.();
                }
            } catch (error) {
                console.error('[Story Mode] card rules could not be saved', error);
                draft.error = 'Not saved. Your rules are still here; use Save rules to try again.';
            } finally {
                instruction.readOnly = false;
                instruction.removeAttribute('data-sbstory-saving');
                refreshDraft();
                if (instruction.isConnected) renderDrawer();
            }
        };
        const saveRulesButton = iconButton({ id: 'sbstory-save-card-rules', icon: 'fa-check', label: 'Save rules', title: 'Save these card rules', base: 'sbstory-reset sbstory-save-rules', onClick: saveRules });
        const refreshDraft = () => {
            const draft = cardDrafts.get(cardKey);
            const text = draft ? draft.error || 'Unsaved changes.' : '';
            if (feedback.textContent !== text) feedback.textContent = text;
            instruction.setAttribute('aria-invalid', String(Boolean(draft?.error)));
            saveRulesButton.hidden = !draft;
            saveRulesButton.disabled = instruction.readOnly;
        };
        instruction.addEventListener('input', () => {
            cardDrafts.set(cardKey, { value: instruction.value, error: '' });
            refreshDraft();
        });
        instruction.addEventListener('change', saveRules);
        const rulesField = field('Co-writing rules for this card (optional)', instruction, 'Replaces the general rules when this card is open. {{length}} becomes the length hint.');
        rulesField.append(feedback, saveRulesButton);
        refreshDraft();
        section.append(rulesField);
        content.append(section);
    }

    // Writing: what the model is told and how much it writes. Grouped so the two rules boxes sit together
    // and the rewrite option is not orphaned after Agents.
    content.append(el('h4', { text: 'Writing' }));

    // When the open card carries its own rules, the general box is not what the model sees: say so on the label.
    const rules = el('textarea', { className: `text_pole sbstory-textarea${cardRulesActive ? ' sbstory-muted' : ''}`, attrs: { id: 'sbstory-opt-rules', rows: '6' } });
    rules.value = settings.rules;
    rules.addEventListener('change', () => {
        api.updateSettings({ rules: rules.value.trim() || DEFAULT_RULES });
        drawerHandlers.onChange?.();
    });
    const rulesField = field(
        rulesLabel,
        rules,
        '{{length}} becomes the length hint; {{user}} is the usual macro.',
    );
    const reset = el('button', { className: 'menu_button sbstory-reset', text: 'Reset rules', attrs: { type: 'button' } });
    reset.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
            event.stopPropagation();
        }
    });
    reset.addEventListener('click', () => {
        rules.value = DEFAULT_RULES;
        api.updateSettings({ rules: DEFAULT_RULES });
        drawerHandlers.onChange?.();
    });
    rulesField.append(reset);
    content.append(rulesField);
    if (api.isStoryChat()) content.append(storyRulesField());

    const length = el('input', { className: 'text_pole', attrs: { id: 'sbstory-opt-length', type: 'text' } });
    length.value = settings.lengthHint;
    length.addEventListener('change', () => {
        api.updateSettings({ lengthHint: length.value.trim() || undefined });
        drawerHandlers.onChange?.();
    });
    content.append(field('How much to write per continuation', length, 'Plain words, e.g. "about a paragraph" or "two short paragraphs".'));

    const cap = el('input', { className: 'text_pole', attrs: { id: 'sbstory-opt-maxtokens', type: 'number', min: '0', step: '10', inputmode: 'numeric' } });
    cap.value = String(settings.maxTokens);
    cap.addEventListener('change', () => {
        const next = api.updateSettings({ maxTokens: cap.value });
        cap.value = String(next.maxTokens);
        drawerHandlers.onChange?.();
    });
    content.append(field('Longest continuation, in tokens', cap, 'The reply is cut off here, like NovelAI\'s output length; press Continue again to keep going. 0 uses your preset\'s response length.'));

    content.append(checkboxRow({
        id: 'sbstory-opt-fullctx',
        label: 'Use story chat context for rewrites',
        checked: settings.transformsUseFullContext,
        onChange: (value) => {
            api.updateSettings({ transformsUseFullContext: value });
            window.dispatchEvent(new CustomEvent('sbstory:role-routing-changed', { detail: { role: 'selection' } }));
        },
    }));
    const rewriteHint = el('div', { className: 'sbstory-hint', attrs: { id: 'sbstory-rewrite-context-hint', role: 'status' },
        text: rewriteContextHint() });
    content.querySelector('#sbstory-opt-fullctx').setAttribute('aria-describedby', rewriteHint.id);
    content.append(rewriteHint);
    content.append(checkboxRow({
        id: 'sbstory-opt-snapshots',
        label: 'Keep a version before big hand edits',
        checked: settings.autoSnapshotEdits,
        onChange: (value) => {
            api.updateSettings({ autoSnapshotEdits: value });
        },
    }));

    const agentSection = el('div');
    agentSection.append(el('h4', { text: 'In-Chat Agents' }));
    const agents = api.listAgents();
    if (agents === null) {
        agentSection.append(el('small', { text: 'In-Chat Agents is not available, so every agent behaves as usual.' }));
    } else {
        agentSection.append(checkboxRow({
            id: 'sbstory-opt-agent-gate',
            label: 'Only the agents ticked below run while Meownuscript is open',
            checked: settings.agentGate,
            onChange: (value) => {
                api.updateSettings({ agentGate: value });
                drawerHandlers.onChange?.();
            },
        }));
        if (agents.length === 0) {
            agentSection.append(el('small', { text: 'You have no agents yet. Add some in the Agents tab and they will show up here.' }));
        }
        const allowed = new Set(settings.allowedAgents);
        for (const agent of agents) {
            const agentRow = checkboxRow({
                id: `sbstory-opt-agent-${agent.id}`,
                label: agentLabel(agent),
                checked: allowed.has(agent.id),
                onChange: (value) => {
                    const next = new Set(api.getSettings().allowedAgents);
                    if (value) {
                        next.add(agent.id);
                    } else {
                        next.delete(agent.id);
                    }
                    api.updateSettings({ allowedAgents: [...next] });
                    api.applyAgentGate();
                },
            });
            agentRow.querySelector('span')?.setAttribute('data-i18n-ignore', '');
            agentSection.append(agentRow);
        }
        if (agents.length > 0) {
            agentSection.append(el('small', { text: 'Unticked agents are paused while Meownuscript is open. Their saved on/off settings do not change.' }));
        }
    }
    content.append(agentSection);

    const consents = api.connectionConsents();
    if (consents.length) content.append(consentSection(consents));
}

/** The row that was forgotten is gone: carry on at the next one, or at the last setting above them. */
function focusAfterForget() {
    const content = drawer?.querySelector('.inline-drawer-content');
    const controls = [...content?.querySelectorAll('button, input, select, textarea, summary') ?? []].filter(node => !node.disabled && node.getClientRects().length);
    (content?.querySelector('.sbstory-consent-forget') ?? controls.at(-1))?.focus();
}

/** What the writer allowed in this story, each with a way to take it back. */
function consentSection(consents) {
    const section = el('div', { className: 'sbstory-consents' });
    section.append(el('h4', { text: 'Connections you allowed in this story' }));
    const context = api.ctx();
    for (const consent of consents) {
        const row = el('div', { className: 'sbstory-consent-row' });
        const using = describeUse(context, consent.use);
        const words = el('p', { attrs: { 'data-i18n-ignore': '' } });
        words.append(el('strong', { text: roleLabel(consent.role) }), consent.saved ? `: ${using} instead of ${describeSaved(context, consent.saved)}` : `: ${using}`);
        const forget = el('button', { className: 'menu_button sbstory-consent-forget', text: 'Forget', attrs: { type: 'button', 'aria-label': `Forget ${using}` } });
        forget.addEventListener('click', async () => {
            const byKeyboard = forget.matches(':focus-visible');
            forget.disabled = true;
            try {
                await api.forgetConsent(consent);
                renderDrawer();
                if (byKeyboard) focusAfterForget();
            } catch (error) {
                console.error('[Story Mode] a connection choice could not be forgotten', error);
                api.toast('error', 'That choice could not be forgotten. Try again.');
                forget.disabled = false;
                if (byKeyboard) forget.focus();
            }
        });
        row.append(words, forget);
        section.append(row);
    }
    section.append(el('small', { text: 'Forget one and Meownuscript asks again before it uses that connection.' }));
    return section;
}

// ---------------------------------------------------------------- mode application / teardown

export function applyState(enabled) {
    const settings = api.getSettings();
    document.body.classList.toggle(BODY_CLASS, enabled);
    document.body.classList.toggle('sbstory-serif', enabled && settings.serif);
    document.body.classList.toggle('sbstory-shade', enabled && settings.shading);
    applyStudio(enabled);
    syncWritingBox(enabled, onSubmit);
    if (!enabled) cleanupManuscript();
    if (bar) {
        placeBar();
        bar.hidden = !enabled;
        if (prewriteTray) prewriteTray.hidden = !enabled;
        refreshBar();
    }
    refreshMenuItem();
    if (enabled) {
        mountVariations();
        showEditHintOnce();
        checkEditor();
        stampBlocks();
        renderManuscript();
    } else {
        removeEmptyPage();
        unmountVariations();
        cancelEditorReveal?.();
        detachPassageEditor();
        lastEditor = null;
        cleanupStamps();
    }
}

export function unmountAll() {
    cancelEditorReveal?.();
    listenerController?.abort();
    listenerController = null;
    delete document.documentElement.dataset.sbstoryEscape;
    const chat = document.getElementById('chat');
    if (chat) {
        delete chat.dataset.sbstoryBound;
    }
    document.body.classList.remove(BODY_CLASS, 'sbstory-serif', 'sbstory-shade');
    syncWritingBox(false);
    unmountStudio();
    cleanupManuscript();
    cleanupStamps();
    unmountVariations();
    detachPassageEditor();
    releaseEntryChrome();
    prewriteTray?.remove();
    prewriteTray = null;
    bar?.remove();
    bar = null;
    stopExportFallback?.();
    stopExportFallback = null;
    directionWrap = null;
    directionInput = null;
    wordCount?.remove();
    wordCount = null;
    useStatusNode(null);
    saveStatus?.remove();
    saveStatus = null;
    unwatchDock();
    barStatus = null;
    barStatusSaveWait = false;
    drawer = null;
    drawerContent = null;
    drawerRerenderPending = false;
    drawerCharacter = undefined;
    lastEditor = null;
}
