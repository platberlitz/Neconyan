/**
 * The text box under the manuscript: its wording while a story is open, and Enter, which continues
 * the story where the host would have sent an ordinary chat message.
 */
import { t } from '../../../../i18n.js';
import { Popup } from '../../../../popup.js';
import { shouldSendOnEnter } from '../../../../RossAscends-mods.js';

const GROUP_CLASS = 'sbstory-group';
const WORDING_ATTRIBUTES = ['connected_text', 'no_connection_text'];

let box = null;

function inGroup() {
    return (globalThis.SillyTavern?.getContext?.()?.groupId ?? null) !== null;
}

function shownAttribute() {
    return document.getElementById('send_form')?.classList.contains('no-connection') ? 'no_connection_text' : 'connected_text';
}

function storyWording() {
    return {
        connected_text: inGroup() ? t`Press Continue to write the next passage.` : t`Write the next lines, or press Continue`,
        no_connection_text: t`Write here, no model needed`,
    };
}

/** The host copies these attributes into the placeholder, so a value it writes later is its new wording. */
function applyWording() {
    const { node, host } = box;
    const words = storyWording();
    for (const name of WORDING_ATTRIBUTES) {
        const current = node.getAttribute(name);
        if (current !== box.words[name]) host[name] = current;
        if (current !== words[name]) node.setAttribute(name, words[name]);
    }
    box.words = words;
    node.placeholder = words[shownAttribute()];
    box.observer.takeRecords();
}

/** Same rule as the host's own Enter key. Commands, and text in a group chat, still belong to the host. */
function continuesStory(event) {
    if (event.key !== 'Enter' || event.isComposing || event.shiftKey || event.ctrlKey || event.altKey) return false;
    if (Popup.util.isPopupOpen() || !shouldSendOnEnter()) return false;
    const text = box.node.value;
    return !text.trimStart().startsWith('/') && !(text && inGroup() && shownAttribute() === 'connected_text');
}

function mount(node, onContinue) {
    const controller = new AbortController();
    box = { node, controller, host: {}, words: {}, observer: new MutationObserver(applyWording) };
    box.observer.observe(node, { attributes: true, attributeFilter: WORDING_ATTRIBUTES });
    node.addEventListener('keydown', (event) => {
        if (!continuesStory(event)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        void onContinue();
    }, { capture: true, signal: controller.signal });
}

function unmount() {
    const { node, controller, host, observer } = box;
    controller.abort();
    observer.disconnect();
    for (const name of WORDING_ATTRIBUTES) {
        if (host[name] === null) node.removeAttribute(name);
        else node.setAttribute(name, host[name]);
    }
    node.placeholder = host[shownAttribute()] ?? '';
    box = null;
}

/** Dresses the host's text box for the manuscript, or hands it back exactly as it was. */
export function syncWritingBox(enabled, onContinue) {
    const node = document.getElementById('send_textarea');
    if (box && (!enabled || box.node !== node)) unmount();
    document.body.classList.toggle(GROUP_CLASS, Boolean(enabled) && inGroup());
    if (!enabled || !node) return;
    if (!box) mount(node, onContinue);
    applyWording();
}
