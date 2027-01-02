// Home is drawn while extensions are still starting. Until every extension is active, a tap
// that could open a chat, a drawer or a tool is kept and then carried out, so it neither gets
// lost nor runs without an extension's hooks. Keep this file free of imports.

const INTERACTIVE = 'button, a[href], summary, select, input, label, [role="button"], [role="tab"], [role="menuitem"], .menu_button, .interactable, .character_select, .group_select, .bogus_folder_select, .drawer-toggle, .inline-drawer-toggle';
const TEXT_FIELD = 'textarea, [contenteditable="true"], input:not([type="checkbox"], [type="radio"], [type="button"], [type="submit"], [type="file"])';
// Typing is always allowed, some controls only change what Home itself shows, and startup may
// itself be waiting for the answer to a dialog.
const IMMEDIATE = `${TEXT_FIELD}, [data-welcome-panel-mode-target], [data-recent-chat-filter], .showMoreChats, dialog, .popup, #toast-container`;
const SEND_BUTTON = '#send_but';
const WAITING_ATTRIBUTE = 'data-startup-waiting';

let started = false;
let holding = false;
/**
 * The one thing that is waiting: a control to press, a message to send or a reply to start.
 * @typedef {object} Held
 * @property {HTMLElement} [control]
 * @property {{ inputId: string, getPlace: () => string, place: string }} [send]
 * @property {{ resolve: (allowed: boolean) => void, getPlace: () => string, place: string, setups: Promise<void>[] }} [reply]
 */
/** @type {Held | null} */
let held = null;
/** @type {Map<Promise<void>, { name: string, folder: string }>} */
const unfinishedSetups = new Map();
let sendAnyway = false;
let showWaiting = () => {};

/** What an extension that has not finished loading is called. */
const unfinishedNames = () => [...new Set([...unfinishedSetups.values()].map(setup => setup.name).filter(Boolean))];

function announce() {
    showWaiting(held && { send: Boolean(held.send), reply: Boolean(held.reply), started, names: unfinishedNames() });
}

/** Whether the message or reply that is kept still has something to wait for. */
function mustStillWait() {
    return held?.reply ? held.reply.setups.some(setup => unfinishedSetups.has(setup)) : unfinishedSetups.size > 0;
}

/** @param {Held} next */
function hold(next) {
    release();
    held = next;
    next.control?.setAttribute(WAITING_ATTRIBUTE, 'true');
    next.control?.setAttribute('aria-busy', 'true');
    if (next.send) window.addEventListener('input', forgetEditedSend, { capture: true });
    announce();
}

function release() {
    const last = held;
    if (!last) return null;
    held = null;
    last.control?.removeAttribute(WAITING_ATTRIBUTE);
    last.control?.removeAttribute('aria-busy');
    last.reply?.resolve(false);
    if (last.send) window.removeEventListener('input', forgetEditedSend, { capture: true });
    announce();
    return last;
}

function pressHeld() {
    // A promise keeps its first answer, so the release below does not take this one back.
    held?.reply?.resolve(held.reply.getPlace() === held.reply.place);
    const last = release();
    if (!last?.control?.isConnected) return;
    // A message kept in one chat must not go out in another.
    if (last.send && last.send.getPlace() !== last.send.place) return;
    last.control.click();
}

function forgetEditedSend(event) {
    // Text that is being changed again is not ready to go. It stays in the box.
    if (event.isTrusted && event.target?.id === held?.send?.inputId) release();
}

function findWaitingControl(event) {
    // Scripts may click controls while they start. Only a person's tap waits.
    if (!event.isTrusted || !(event.target instanceof Element) || event.target.closest(IMMEDIATE)) return null;
    const control = event.target.closest(INTERACTIVE);
    return control instanceof HTMLElement ? control : null;
}

function holdEvent(event) {
    const control = findWaitingControl(event);
    if (!control) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    holdControl(control);
}

function holdKey(event) {
    // keyboard.js turns Enter into a scripted click, which would otherwise pass as not being a tap.
    if (event.key === 'Enter' || event.key === ' ') holdEvent(event);
}

function skipFastTap(event) {
    // On iPhones Send acts on the touch and then ignores clicks for a while, which would
    // swallow the kept tap. Without the touch the ordinary click arrives and is kept.
    if (event.isTrusted && event.target instanceof Element && event.target.closest(SEND_BUTTON)) {
        event.stopImmediatePropagation();
    }
}

const LISTENERS = [
    ['click', holdEvent],
    ['keydown', holdKey],
    ['touchstart', skipFastTap],
    ['touchend', skipFastTap],
];

/** Keeps one control to press when startup finishes, and shows it as waiting. The last one wins. */
export function holdControl(control) {
    if (control) hold({ control });
}

/**
 * Keeps a message in its box while extensions are still loading, so it does not go out without
 * their hooks. It is sent when they have finished or when the person chooses not to wait.
 * @param {string} buttonId Send button to press later
 * @param {string} inputId Box that holds the text
 * @param {() => string} getPlace Identifies the chat the message belongs to
 * @returns {boolean} true when the message has to wait
 */
export function holdSend(buttonId, inputId, getPlace) {
    const late = started && !sendAnyway && unfinishedSetups.size > 0;
    if (!isStarting() && !late) return false;
    const control = document.getElementById(buttonId);
    if (control) hold({ control, send: { inputId, getPlace, place: getPlace() } });
    return true;
}

/**
 * Asks whether a reply may start now. Call it before anything in the chat is changed, because
 * the chat has to stay as it is while the reply waits for extensions that are still loading.
 * @param {() => string} getPlace Identifies the chat the reply belongs to
 * @param {{ signal?: AbortSignal, automatic?: boolean, requestedBy?: object }} [options] automatic when no person asked
 * for it, so it never takes the place of something a person is waiting for. requestedBy was given to rememberCaller.
 * @returns {true | Promise<boolean>} false when the reply was given up
 */
export function mayStartReply(getPlace, { signal, automatic = false, requestedBy } = {}) {
    // Startup may itself wait for a command that runs at startup, so nothing waits here before it has finished.
    if (!started || sendAnyway || !unfinishedSetups.size) return true;
    // An extension that asks for a reply during its own set-up must not wait for itself.
    const own = [...callersOwnSetups(), ...(ownRequests.get(requestedBy) ?? [])];
    const setups = [...unfinishedSetups.keys()].filter(setup => !own.includes(setup));
    if (!setups.length) return true;
    if (signal?.aborted || (automatic && held)) return Promise.resolve(false);
    return new Promise(resolve => {
        const reply = { resolve, getPlace, place: getPlace(), setups };
        signal?.addEventListener('abort', () => {
            if (held?.reply === reply) release();
        }, { once: true });
        hold({ reply });
    });
}

/** Goes on with the kept message or reply without the extensions that are still loading. */
export function sendHeldNow() {
    if (!started) return;
    sendAnyway = true;
    if (held?.send || held?.reply) pressHeld();
}

/** Gives up the kept reply. The chat was not changed for it. */
export function cancelHeldReply() {
    if (held?.reply) release();
}

/** @param {(waiting: { send: boolean, reply: boolean, started: boolean, names: string[] } | null) => void} show */
export function onStartupWaiting(show) {
    showWaiting = show;
}

/** Keeps taps from now until startup finishes. */
export function holdTapsUntilStarted() {
    if (started || holding) return;
    holding = true;
    for (const [type, listener] of LISTENERS) {
        window.addEventListener(type, listener, { capture: true, passive: type.startsWith('touch') });
    }
}

export function isStarting() {
    return holding && !started;
}

/**
 * For an extension that is still loading, or whose own set-up goes on after its script has loaded:
 * messages and replies wait for this promise. Opening a chat or a page does not. A set-up that fails
 * counts as finished.
 * @param {Promise<unknown>} setup
 * @param {string} name Shown to a person who is waiting for it
 * @param {string} [folder] The extension's path, which tells its own requests from a person's
 */
export function holdRepliesFor(setup, name, folder = '') {
    sendAnyway = false;
    const finished = Promise.resolve(setup).then(() => {}, () => {}).then(() => {
        unfinishedSetups.delete(finished);
        if (!started || !(held?.send || held?.reply)) return;
        if (mustStillWait()) announce();
        else pressHeld();
    });
    unfinishedSetups.set(finished, { name, folder });
}

/** The files whose code is running right now. */
export function callerStack() {
    const limit = Error.stackTraceLimit;
    Error.stackTraceLimit = 50;
    const stack = String(new Error().stack);
    Error.stackTraceLimit = limit;
    return stack;
}

/** The unfinished set-ups of the extension whose code is running right now. */
function callersOwnSetups() {
    const caller = callerStack();
    return [...unfinishedSetups].filter(([, { folder }]) => folder && caller.includes(folder)).map(([setup]) => setup);
}

/** @type {WeakMap<object, Promise<void>[]>} */
const ownRequests = new WeakMap();

/**
 * Remembers which extension asked for work that starts a reply only later. Not every browser still knows
 * the caller by then, so call this before the first await and pass the same object to mayStartReply.
 * @param {object} request
 */
export function rememberCaller(request) {
    if (!unfinishedSetups.size || ownRequests.has(request)) return;
    ownRequests.set(request, callersOwnSetups());
}

/**
 * Ends the wait and carries out the kept tap. A kept message goes on waiting for extensions
 * that are still loading.
 * @param {{ replay?: boolean }} [options] replay is false when startup failed
 */
export function finishStartup({ replay = true } = {}) {
    if (started) return;
    started = true;
    for (const [type, listener] of LISTENERS) {
        window.removeEventListener(type, listener, { capture: true });
    }
    if (!replay) release();
    else if ((held?.send || held?.reply) && mustStillWait()) announce();
    else pressHeld();
}
