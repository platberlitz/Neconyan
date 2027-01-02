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
/** @type {HTMLElement | null} */
let heldControl = null;
/** @type {Set<Promise<void>>} */
const unfinishedSetups = new Set();

function releaseHeldControl() {
    const control = heldControl;
    heldControl = null;
    control?.removeAttribute(WAITING_ATTRIBUTE);
    control?.removeAttribute('aria-busy');
    return control;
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
    releaseHeldControl();
    if (!control) return;
    heldControl = control;
    control.setAttribute(WAITING_ATTRIBUTE, 'true');
    control.setAttribute('aria-busy', 'true');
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
 * For an extension whose own set-up goes on after its script has loaded: kept taps also wait
 * for this promise. A set-up that fails counts as finished.
 * @param {Promise<unknown>} setup
 */
export function waitBeforeStart(setup) {
    if (started) return;
    const finished = Promise.resolve(setup).then(() => {}, () => {}).then(() => {
        unfinishedSetups.delete(finished);
    });
    unfinishedSetups.add(finished);
}

/** Resolves when those set-ups have finished, or after the limit. Waits only while taps are kept. */
export async function settleBeforeStart(limit = 10_000) {
    if (!isStarting() || !unfinishedSetups.size) return;
    let timer;
    const timeout = new Promise(resolve => { timer = setTimeout(resolve, limit); });
    await Promise.race([Promise.all(unfinishedSetups), timeout]);
    clearTimeout(timer);
}

/**
 * Ends the wait and carries out the kept tap.
 * @param {{ replay?: boolean }} [options] replay is false when startup failed
 */
export function finishStartup({ replay = true } = {}) {
    if (started) return;
    started = true;
    for (const [type, listener] of LISTENERS) {
        window.removeEventListener(type, listener, { capture: true });
    }
    const control = releaseHeldControl();
    if (replay && control?.isConnected) control.click();
}
