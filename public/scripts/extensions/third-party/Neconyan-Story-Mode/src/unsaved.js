/**
 * Looks after everything the writer has typed or generated that the server has not confirmed:
 * the local copies, the save status beside the word count and the notices above the dock.
 */
import * as api from './api.js';
import { DraftRefusedError, draftStore } from './drafts.js';
import { clearNotice, clearNotices, showNotice } from './notices.js';
import {
    duplicateBlankStory,
    openBlankStory,
    openStory,
    setStandaloneListeners,
} from './standalone.js';
import { captureSource } from './state-contract.js';
import { getCurrentLocale, t } from '../../../../i18n.js';

const TYPING_DELAY_MS = 300;
const TEXT = 'text';
const PASSAGES = 'passages';
/** How many of the last passages can hold text whose confirmation never arrived. */
const RECENT_PASSAGES = 3;

let current = null;
let ticket = 0;
let controller = null;
let addText = null;
let continueOrAdd = null;
let addFailed = false;
let statusNode = null;
let lastState = '';
/** Whether the writer has typed since the page opened. Until then the box can hold what the app put back after a reload. */
let typedHere = false;

const composer = () => /** @type {HTMLTextAreaElement | null} */ (document.getElementById('send_textarea'));
const boxText = () => composer()?.value ?? '';

export function scopeOf(context) {
    const { handle, locator } = captureSource(context);
    if (!handle || !locator.chatId) {
        return null;
    }
    return {
        account: handle,
        scope: locator.scope,
        ownerId: String(locator.groupId ?? locator.characterAvatar ?? ''),
        chatId: locator.chatId,
    };
}

const scopeKey = (scope) => JSON.stringify([scope.account, scope.scope, scope.ownerId, scope.chatId]);

function setBox(text) {
    const box = composer();
    if (!box) {
        return;
    }
    box.value = text;
    box.dispatchEvent(new Event('input', { bubbles: true }));
}

function savedAt(at) {
    const date = new Date(at);
    const time = { hour: '2-digit', minute: '2-digit' };
    const today = date.toDateString() === new Date().toDateString();
    const options = today ? time : { day: 'numeric', month: 'short', ...time };
    try {
        return new Intl.DateTimeFormat(getCurrentLocale(), options).format(date);
    } catch {
        return new Intl.DateTimeFormat(undefined, options).format(date);
    }
}

/* Local copies */

function copyRefused(error) {
    if (!(error instanceof DraftRefusedError)) {
        console.warn('[Meownuscript] The local copy could not be kept.', error);
    }
    showNotice('storage', {
        tone: 'warning',
        text: t`Couldn't keep a local copy. Add or export before you leave this page.`,
    });
}

async function keep(story, field, value) {
    try {
        await draftStore().put(story.scope, field, value);
        if (story === current) {
            clearNotice('storage');
        }
        return true;
    } catch (error) {
        if (story === current) {
            copyRefused(error);
        }
        return false;
    }
}

async function drop(story, field) {
    try {
        await draftStore().remove(story.scope, field);
    } catch (error) {
        console.warn('[Meownuscript] An old local copy could not be removed.', error);
    }
}

async function keepText(story) {
    clearTimeout(story.timer);
    story.timer = 0;
    const text = story.typed;
    if (!text.trim()) {
        return false;
    }
    if (story.stored === text) {
        return true;
    }
    const kept = await keep(story, TEXT, text);
    if (kept) {
        story.stored = text;
    }
    return kept;
}

function forget(story) {
    clearTimeout(story.timer);
    Object.assign(story, { timer: 0, typed: '', stored: null, consumed: null });
    if (story === current) {
        clearNotice('typing');
    }
    return drop(story, TEXT);
}

/** The box was added to the story and the server confirmed it. */
export function forgetText() {
    addFailed = false;
    if (current) {
        void forget(current);
    }
}

function onInput(event) {
    if (event.isTrusted) {
        typedHere = true;
    }
    const story = current;
    if (!story || story.entering) {
        return;
    }
    const text = boxText();
    if (text.trim()) {
        if (event.isTrusted && story.restored) {
            story.restored = false;
            clearNotice('typing');
        }
        story.typed = text;
        story.consumed = null;
        clearTimeout(story.timer);
        story.timer = setTimeout(() => void keepText(story), TYPING_DELAY_MS);
        return;
    }
    if (event.isTrusted) {
        void forget(story);
        return;
    }
    // The app emptied the box, so the text is on its way into the story but not confirmed yet.
    if (story.typed.trim() && !story.consumed) {
        story.consumed = { at: Date.now(), length: api.ctx().chat?.length ?? 0 };
        void keepText(story);
    }
}

function keepOnLeavingPage() {
    const story = current;
    if (!story) {
        return;
    }
    if (story.typed.trim() && story.stored !== story.typed) {
        draftStore().putNow(story.scope, TEXT, story.typed);
    }
    if (story.passages.length) {
        draftStore().putNow(story.scope, PASSAGES, story.passages);
    }
}

function keepPassages(changes) {
    const story = current;
    if (!story || !changes?.length) {
        return;
    }
    const typed = boxText().trim();
    for (const change of changes) {
        if (!change.mes?.trim() || (typed && change.mes.trim() === typed)) {
            continue;
        }
        const at = story.passages.findIndex((entry) => entry.index === change.index);
        if (at < 0) {
            story.passages.push({ ...change });
        } else if (!story.passages[at].mes.startsWith(change.mes)) {
            story.passages[at] = { ...change };
        }
    }
    if (story.passages.length) {
        void keep(story, PASSAGES, story.passages);
    }
}

async function setPassages(story, passages) {
    story.passages = passages;
    if (passages.length) {
        await keep(story, PASSAGES, passages);
    } else {
        await drop(story, PASSAGES);
        if (story === current) {
            clearNotice('passages');
        }
    }
}

/** The server holds these passages now. */
function confirmed(messages, startedAt) {
    const story = current;
    if (!story) {
        return;
    }
    const texts = messages.map((message) => message?.mes ?? '');
    if (story.consumed && startedAt >= story.consumed.at) {
        const typed = story.typed.trim();
        if (texts.length > story.consumed.length || texts.some((text) => text.includes(typed))) {
            void forget(story);
        }
    }
    if (story.passages.length) {
        const saved = new Set(texts);
        const left = story.passages.filter((entry) => !saved.has(entry.mes));
        if (left.length !== story.passages.length) {
            void setPassages(story, left);
        }
    }
}

/* Coming back to a story */

function offerText(story, record) {
    const inBox = boxText();
    const discard = {
        label: t`Discard`,
        onClick: () => {
            if (boxText() === record.value) {
                setBox('');
            }
            return forget(story);
        },
    };
    if (!inBox.trim() || (!typedHere && record.value.startsWith(inBox))) {
        setBox(record.value);
        Object.assign(story, { typed: record.value, stored: record.value, consumed: null, restored: true });
        showNotice('typing', { text: t`Restored what you were typing.`, actions: [discard] });
        return;
    }
    if (inBox === record.value) {
        Object.assign(story, { typed: record.value, stored: record.value });
        return;
    }
    showNotice('typing', {
        text: t`There is unsaved text here from ${savedAt(record.at)}.`,
        actions: [{
            label: t`Put it back`,
            primary: true,
            onClick: () => {
                const now = boxText();
                setBox(now.trim() ? `${now}\n\n${record.value}` : record.value);
                clearNotice('typing');
            },
        }, {
            label: t`Discard`,
            onClick: () => {
                clearNotice('typing');
                return boxText().trim() ? keepText(story) : forget(story);
            },
        }],
    });
}

function offerPassages(story, at) {
    const count = story.passages.length;
    if (!count) {
        return;
    }
    const when = savedAt(at);
    showNotice('passages', {
        text: count === 1
            ? t`You have 1 unsaved passage from ${when}.`
            : t`You have ${count} unsaved passages from ${when}.`,
        actions: [{
            label: t`Put it back`,
            primary: true,
            onClick: async () => {
                if (await api.putBackPassages(story.passages) && story === current) {
                    await setPassages(story, []);
                }
            },
        }, {
            label: t`Discard`,
            onClick: () => setPassages(story, []),
        }],
    });
}

async function enter(scope, { offer = true } = {}) {
    const mine = ++ticket;
    const story = {
        scope,
        key: scopeKey(scope),
        typed: '',
        stored: null,
        consumed: null,
        passages: [],
        timer: 0,
        entering: false,
    };
    current = story;
    addFailed = false;
    showOpenState();
    let startedWith = boxText();
    let text = null;
    let passages = null;
    try {
        [text, passages] = await Promise.all([
            draftStore().get(scope, TEXT),
            draftStore().get(scope, PASSAGES),
        ]);
    } catch (error) {
        console.warn('[Meownuscript] The local copies could not be read.', error);
    }
    if (mine !== ticket || current !== story || !offer) {
        return;
    }
    const putBack = boxText();
    if (!typedHere && putBack.trim() && !text?.value?.startsWith?.(putBack)) {
        // The app keeps one text for the whole account, so after a reload it can belong to another story,
        // or be a passage that was added just before the page closed.
        const added = (api.ctx().chat ?? []).slice(-RECENT_PASSAGES).some((message) => message?.mes?.trim() === putBack.trim());
        const elsewhere = added || await draftStore().heldElsewhere(scope, TEXT, putBack);
        if (mine !== ticket || current !== story) {
            return;
        }
        if (elsewhere && !typedHere && boxText() === putBack) {
            clearTimeout(story.timer);
            Object.assign(story, { timer: 0, typed: '', entering: true });
            setBox('');
            story.entering = false;
            startedWith = '';
        }
    }
    const messages = api.ctx().chat ?? [];
    const saved = new Set(messages.map((message) => message?.mes));
    if (Array.isArray(passages?.value)) {
        // Anything that failed while the copies were being read is newer than what was stored.
        const known = new Set(story.passages.map((entry) => entry.index));
        const left = passages.value.filter((entry) => typeof entry?.mes === 'string' && !saved.has(entry.mes) && !known.has(entry.index));
        if (left.length !== passages.value.length) {
            await setPassages(story, [...left, ...story.passages]);
        } else {
            story.passages = [...left, ...story.passages];
        }
        if (mine !== ticket) {
            return;
        }
        offerPassages(story, passages.at);
    }
    if (typeof text?.value === 'string' && text.value.trim()) {
        const typed = text.value.trim();
        const recent = messages.slice(-RECENT_PASSAGES).some((message) => message?.mes?.trim() === typed);
        const covered = story.passages.some((entry) => entry.mes.includes(typed));
        if (recent || covered) {
            if (!story.typed) {
                await drop(story, TEXT);
            }
        } else if (!story.typed || story.typed === startedWith || !typedHere) {
            offerText(story, text);
        }
    } else if (startedWith.trim() && !story.typed) {
        story.typed = startedWith;
        void keepText(story);
    }
}

async function leave(story, { otherChat }) {
    const text = story.typed;
    const kept = await keepText(story);
    // The box is shared by every chat, so text that belongs to the story goes with it.
    if (otherChat && kept && !story.consumed && boxText() === text && current?.key !== story.key) {
        const next = current;
        if (next) {
            next.entering = true;
        }
        setBox('');
        if (next) {
            next.entering = false;
        }
    }
}

/** Follows the open chat. Safe to call as often as the presentation is refreshed. */
export async function syncUnsaved(enabled) {
    if (!controller) {
        return;
    }
    const scope = enabled ? scopeOf(api.ctx()) : null;
    if ((scope && scopeKey(scope)) === (current?.key ?? null)) {
        return;
    }
    const before = current;
    current = null;
    const mine = ++ticket;
    clearNotices();
    setStatus('');
    if (before) {
        const open = scopeOf(api.ctx());
        await leave(before, { otherChat: !open || scopeKey(open) !== before.key });
        if (mine !== ticket) {
            return;
        }
    }
    if (scope) {
        await enter(scope);
    }
}

/* Save status */

const STATUS_TEXT = {
    saving: () => t`Saving`,
    saved: () => t`Saved`,
    failed: () => t`Not saved`,
    readonly: () => t`Read-only`,
};

function setStatus(state) {
    lastState = state;
    if (statusNode) {
        statusNode.textContent = STATUS_TEXT[state]?.() ?? '';
        statusNode.dataset.state = state;
        statusNode.hidden = !state;
    }
}

/** The node is owned by the dock; this module only fills it. */
export function useStatusNode(node) {
    statusNode = node;
    setStatus(lastState);
}

function showOpenState() {
    const story = openStory();
    setStatus(story?.status ?? '');
    if (story?.readOnly) {
        showReadOnly(story);
    }
}

function showReadOnly(story) {
    showNotice('save', {
        tone: 'warning',
        text: t`This story's file is damaged. You're reading the copy from before its last save, and it can't be changed here.`,
        actions: [{
            label: t`Make a copy to carry on`,
            primary: true,
            onClick: async () => {
                try {
                    const copy = await duplicateBlankStory(story.id);
                    if (copy.memoriesLeftOut) api.toast('warning', 'The new story was made, but its memories could not be copied. Mewmory starts empty there.');
                    await openBlankStory(copy.id);
                } catch (error) {
                    api.toast('error', error?.message || t`The copy could not be made. Try again.`);
                }
            },
        }],
    });
}

function download(text, name) {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Everything on screen, saved or not, as plain text. */
function downloadCopy() {
    const { text, fileName } = api.manuscript();
    const shown = new Set((api.ctx().chat ?? []).map((message) => message?.mes));
    const unsaved = (current?.passages ?? []).map((entry) => entry.mes).filter((mes) => !shown.has(mes));
    const parts = [text, ...unsaved, boxText()].filter((part) => part?.trim());
    download(`${parts.join('\n\n')}\n`, `${fileName || 'Story'}.txt`);
}

async function tryAgain() {
    if (addFailed && boxText().trim() && addText) {
        await addText();
        return;
    }
    await api.saveAgain();
}

async function reloadStory() {
    const story = current;
    if (story) {
        await keepText(story);
    }
    await api.ctx().reloadCurrentChat();
    if (story && current === story) {
        await enter(story.scope);
    }
}

function showFailure(error) {
    const copy = { label: t`Download a copy`, onClick: downloadCopy };
    const code = error?.code ?? '';
    if (code === 'STORY_CONFLICT' || code === 'STORY_WOULD_SHRINK') {
        showNotice('save', {
            tone: 'warning',
            text: t`This story changed on another device. Reload it before you carry on - your unsaved text is still in the box.`,
            actions: [{ label: t`Reload`, primary: true, onClick: reloadStory }, copy],
        });
    } else if (code === 'STORY_TOO_LARGE') {
        showNotice('save', {
            tone: 'warning',
            text: t`This story is at its size limit. Export it, then carry on in a new story.`,
            actions: [copy],
        });
    } else if (code === 'STORY_STUDIO_ACCOUNT_CHANGED') {
        showNotice('save', {
            tone: 'warning',
            text: t`Another account is signed in now, so nothing was saved. Your text is kept for the account you wrote it in.`,
            actions: [copy],
        });
    } else if (code === 'STORY_NOT_FOUND') {
        showNotice('save', {
            tone: 'warning',
            text: t`This story was deleted somewhere else. Download a copy if you want to keep the text.`,
            actions: [copy],
        });
    } else if (code !== 'STORY_READ_ONLY') {
        showNotice('save', {
            tone: 'warning',
            text: t`Not saved. Your text is still here - try again, or download a copy.`,
            actions: [{ label: t`Try again`, primary: true, onClick: tryAgain }, copy],
        });
    }
}

/** Add could not be confirmed. The words stay in the box and on this device. */
export function addWasRefused(error) {
    addFailed = true;
    const story = current;
    if (story) {
        story.typed = boxText();
        story.consumed = null;
        void keepText(story);
    }
    if (!api.isBlankStory()) {
        setStatus('failed');
        showFailure(error);
    }
}

function passageUnsaved({ index, message, base }) {
    keepPassages([{
        index,
        mes: message?.mes ?? '',
        name: message?.name ?? '',
        is_user: Boolean(message?.is_user),
        base: base ?? null,
    }]);
    if (!api.isBlankStory()) {
        setStatus('failed');
    }
}

function chatSaved({ chat, startedAt }) {
    // A blank story reports its own saves, including those the app makes by itself.
    if (api.isBlankStory()) {
        return;
    }
    confirmed(chat, startedAt);
    if (lastState === 'failed') {
        setStatus('');
        clearNotice('save');
    }
}

function isOpen(source) {
    return current?.scope.scope === 'standalone' && current.scope.chatId === source.id;
}

export function mountUnsaved({ add, submit }) {
    unmountUnsaved();
    controller = new AbortController();
    addText = add;
    continueOrAdd = submit;
    const { signal } = controller;
    // Delegated, because the text box can be replaced while the page is open.
    document.addEventListener('input', (event) => {
        if (event.target === composer()) {
            onInput(event);
        }
    }, { signal });
    window.addEventListener('pagehide', keepOnLeavingPage, { signal });
    window.addEventListener('neconyan:account-changing', keepOnLeavingPage, { signal });
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
            keepOnLeavingPage();
        }
    }, { signal });
    api.setHooks({ passageUnsaved, chatSaved });
    setStandaloneListeners({
        status(source, state, error) {
            if (!isOpen(source)) {
                return;
            }
            setStatus(state);
            if (state === 'saved') {
                addFailed = false;
                clearNotice('save');
            } else if (state === 'failed') {
                showFailure(error);
            }
        },
        unsaved(source, changes) {
            if (isOpen(source)) {
                keepPassages(changes);
            }
        },
        saved(source, { messages, startedAt }) {
            if (isOpen(source)) {
                confirmed(messages, startedAt);
            }
        },
        sizeWarning(source, { bytes, limit }) {
            if (isOpen(source)) {
                showNotice('size', {
                    text: t`This story has used ${Math.floor((bytes / limit) * 100)}% of its size limit. Plan to carry on in a new story soon.`,
                    actions: [{ label: t`Got it`, onClick: () => clearNotice('size') }],
                });
            }
        },
        mayGenerate: (details) => api.mayGenerateHere(details),
        submit: () => continueOrAdd?.(),
    });
    void draftStore().removeExpired().catch((error) => console.warn('[Meownuscript] Old local copies could not be cleared.', error));
}

export function unmountUnsaved() {
    if (!controller) {
        return;
    }
    keepOnLeavingPage();
    clearTimeout(current?.timer);
    controller.abort();
    controller = null;
    current = null;
    ticket += 1;
    addText = null;
    continueOrAdd = null;
    api.setHooks({ passageUnsaved: null, chatSaved: null });
    clearNotices();
    setStatus('');
}

/** Local copies go with the story they belong to. */
export async function forgetStory(id) {
    const account = scopeOf(api.ctx())?.account ?? String(api.ctx().getCurrentUserHandle?.() ?? '');
    try {
        await draftStore().removeStory({ account, scope: 'standalone', ownerId: '', chatId: id });
    } catch (error) {
        console.warn('[Meownuscript] The local copies of a deleted story could not be removed.', error);
    }
}
